import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import mime from 'mime-types'
import { promises as Editor } from '../Features/Editor/EditorController.mjs'
import Realtime from '../Features/Editor/EditorRealTimeController.mjs'
import Errors from '../Features/Errors/Errors.js'
import DocumentUpdater from '../Features/DocumentUpdater/DocumentUpdaterHandler.mjs'
import History from '../Features/History/HistoryManager.mjs'
import { fileTreeIsInHistory } from '../Features/History/HistoryOTMigrationStages.mjs'
import ProjectGetter from '../Features/Project/ProjectGetter.mjs'
import Update from '../Features/Project/ProjectEntityUpdateHandler.mjs'
import SafePath from '../Features/Project/SafePath.mjs'
import FileImport from '../Features/Uploads/FileSystemImportManager.mjs'
import FileType from '../Features/Uploads/FileTypeManager.mjs'
import LockManager from '../infrastructure/LockManager.mjs'
import { ToolError } from './errors.mjs'

const MiB = 1024 * 1024
const MAX_DOWNLOAD = 100 * MiB
const SOURCE = 'mcp'
const inlineImages = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])

function validatePath(path) {
  const parts = path.split('/')
  if (!SafePath.isAllowedLength(path) || /^[a-z]:/i.test(path) ||
      parts.some(p => !SafePath.isCleanFilename(p) || SafePath.isBlockedFilename(p))) {
    throw new ToolError('Use an exact project-relative path with valid nonempty names and / separators.')
  }
}

// Return only public identifiers. Never include linked-file settings or a
// history blob identifier in a project listing.
function describe({ path, id, type }) {
  if (type === 'folder') return { path, type, folderId: id }
  const result = { path, type, fileId: id }
  if (type === 'doc') result.documentId = id
  return result
}

async function tree({ projectId }) {
  const project = await ProjectGetter.promises.getProject(projectId, {
    rootFolder: 1, rootDoc_id: 1, 'overleaf.history.otMigrationStage': 1,
  })
  if (!project?.rootFolder?.[0] || fileTreeIsInHistory(project)) {
    throw new ToolError('This project does not have a supported Overleaf CE file tree.')
  }
  const rootDocId = project.rootDoc_id?.toString() ?? null
  const entries = new Map()
  let mainFile = null
  function visit(folder, prefix) {
    for (const [field, type] of [['docs', 'doc'], ['fileRefs', 'file'], ['folders', 'folder']]) {
      for (const item of folder[field] || []) {
        const path = prefix + item.name
        const id = item._id.toString()
        if (entries.has(path)) throw new ToolError('Ambiguous project path. Resolve duplicate names in Overleaf.')
        entries.set(path, { path, type, id, hash: item.hash })
        if (type === 'doc' && id === rootDocId) mainFile = path
        if (type === 'folder') visit(item, path + '/')
      }
    }
  }
  const root = project.rootFolder[0]
  visit(root, '')
  return { entries, rootId: root._id.toString(), mainFile, rootDocId }
}

async function list(ctx) {
  const { entries, mainFile, rootDocId } = await tree(ctx)
  const files = [], folders = []
  for (const entry of entries.values()) {
    const group = entry.type === 'folder' ? folders : files
    group.push(describe(entry))
  }
  return { files, folders, mainFile, rootDocId }
}

function lookup({ entries }, path, kind, expectedId) {
  validatePath(path)
  const entry = entries.get(path)
  if (!entry || (kind === 'folder') !== (entry.type === 'folder')) {
    throw new ToolError('No matching ' + kind + ' at this path. List the project again.')
  }
  if (kind === 'doc' && entry.type !== 'doc') throw new ToolError('Expected an editable text document.')
  if (expectedId !== undefined && expectedId !== entry.id) {
    throw new ToolError('The ID at this path has changed. List or read the file again.')
  }
  return entry
}

function destination(snapshot, path) {
  validatePath(path)
  if (snapshot.entries.has(path)) throw new ToolError('The destination already exists.')
  const slash = path.lastIndexOf('/')
  const name = path.slice(slash + 1)
  if (name.length >= 150) throw new ToolError('Use a name shorter than 150 characters.')
  const parentId = slash < 0 ? snapshot.rootId : lookup(snapshot, path.slice(0, slash), 'folder').id
  return { parentId, name }
}

export async function checkUploadPath(ctx, path) {
  return destination(await tree(ctx), path)
}

// Both upload paths go through the editor's normal type detection, hooks,
// history and real-time notifications. Only transfer.mjs supplies a disk path.
export async function uploadFile(ctx, path, buffer, overwrite = false) {
  if (overwrite) throw new ToolError('Uploads cannot overwrite an existing file.')
  const { parentId, name } = await checkUploadPath(ctx, path)
  let dir
  try {
    let fsPath
    if (Buffer.isBuffer(buffer)) {
      dir = await mkdtemp(join(tmpdir(), 'overleaf-mcp-file-'))
      fsPath = join(dir, 'payload')
      await writeFile(fsPath, buffer, { flag: 'wx', mode: 0o600 })
    } else {
      fsPath = buffer.fsPath
    }
    const entity = await FileImport.promises.addEntity(
      ctx.userId, ctx.projectId, parentId, name, fsPath, false
    )
    return describe({ path, id: entity._id.toString(), type: entity.type })
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true })
  }
}

function lines(content) {
  if (!FileType.isEditable(content)) {
    throw new ToolError('Overleaf cannot edit this text. Check the size, NUL characters and non-BMP characters.')
  }
  return content.split(/\r\n?|\n/)
}

async function create(ctx, { path, content }) {
  const { parentId, name } = destination(await tree(ctx), path)
  const isFolder = content === undefined
  const item = isFolder
    ? await Editor.addFolder(ctx.projectId, parentId, name, SOURCE, ctx.userId)
    : await Editor.addDoc(ctx.projectId, parentId, name, lines(content), SOURCE, ctx.userId)
  return describe({ path, id: item._id.toString(), type: isFolder ? 'folder' : 'doc' })
}

async function readDoc(ctx, entry) {
  // -1 requests the current live document, including edits not flushed to Mongo.
  const { lines, version } = await DocumentUpdater.promises.getDocument(ctx.projectId, entry.id, -1)
  return { ...describe(entry), content: lines.join('\n'), version }
}

async function read(ctx, { path }) {
  return readDoc(ctx, lookup(await tree(ctx), path, 'doc'))
}

// Hold the editor's own structure lock from path/ID checks through mutation.
// Calling the handler's withoutLock variant avoids reacquiring the same lock.
function mutate(fn) {
  return (ctx, args) => LockManager.promises.runWithLock(
    Update.LOCK_NAMESPACE, ctx.projectId,
    async () => fn(ctx, args, await tree(ctx))
  )
}

async function write(ctx, { path, content, expectedDocumentId, expectedVersion }, snapshot) {
  const item = lookup(snapshot, path, 'doc', expectedDocumentId)
  try {
    // document-updater checks the version under its separate document lock.
    const { version } = await Update.promises.setDocIfVersion.withoutLock(
      ctx.projectId, item.id, { lines: lines(content), version: expectedVersion }, SOURCE, ctx.userId
    )
    return { ...describe(item), version }
  } catch (err) {
    if (err instanceof Errors.DocVersionMismatchError) {
      throw new ToolError('Version conflict. Read the document again and merge the latest edits before retrying.')
    }
    if (err instanceof Errors.FileTooLargeError) throw new ToolError('Text exceeds the Overleaf document limit.')
    throw err
  }
}

function checkMainPath(path) {
  if (!Update.isPathValidForRootDoc(path)) throw new ToolError('Invalid main document extension. Choose a .tex file.')
}

async function setMain(ctx, { path, expectedDocumentId }, snapshot) {
  const item = lookup(snapshot, path, 'doc', expectedDocumentId)
  checkMainPath(path)
  if (item.id !== snapshot.rootDocId) await Editor.setRootDoc(ctx.projectId, item.id)
  return { ...describe(item), mainFile: path, rootDocId: item.id }
}

function rename(kind) {
  return mutate(async (ctx, { path, newName, expectedFileId, expectedFolderId }, snapshot) => {
    const item = lookup(snapshot, path, kind, expectedFileId ?? expectedFolderId)
    if (!SafePath.isCleanFilename(newName)) throw new ToolError('Provide a new basename without any directory.')
    const target = path.slice(0, path.lastIndexOf('/') + 1) + newName
    if (target === path) return describe(item)
    destination(snapshot, target)
    if (item.id === snapshot.rootDocId) checkMainPath(target)
    if (kind === 'folder') {
      for (const child of snapshot.entries.keys()) {
        if (child.startsWith(path + '/') && !SafePath.isAllowedLength(target + child.slice(path.length))) {
          throw new ToolError('Renaming the folder would make a descendant path too long.')
        }
      }
    }
    await Update.promises.renameEntity.withoutLock(ctx.projectId, item.id, item.type, newName, ctx.userId, SOURCE)
    // This spelling is part of Overleaf's editor socket protocol.
    Realtime.emitToRoom(ctx.projectId, 'reciveEntityRename', item.id, newName)
    return describe({ ...item, path: target })
  })
}

function remove(kind) {
  return mutate(async (ctx, args, snapshot) => {
    const { path, expectedFileId, expectedDocumentId, expectedFolderId, recursive } = args
    if (kind === 'file' && Boolean(expectedFileId) === Boolean(expectedDocumentId)) {
      throw new ToolError('Supply exactly one current file ID.')
    }
    const item = lookup(snapshot, path, kind, expectedFileId ?? expectedDocumentId ?? expectedFolderId)
    if (snapshot.mainFile === path || snapshot.mainFile?.startsWith(path + '/')) {
      throw new ToolError('Set a different main document before deleting this file or folder.')
    }
    if (kind === 'folder' && !recursive && [...snapshot.entries.keys()].some(p => p.startsWith(path + '/'))) {
      throw new ToolError('This folder has contents. Deleting all current descendants requires recursive=true.')
    }
    await Update.promises.deleteEntity.withoutLock(ctx.projectId, item.id, item.type, ctx.userId, SOURCE)
    Realtime.emitToRoom(ctx.projectId, 'removeEntity', item.id, SOURCE)
    return { ...describe(item), deleted: true }
  })
}

function checkSize(size, limit, offset) {
  if (!Number.isSafeInteger(size) || size < 0) throw new ToolError('Cannot determine file size.')
  if (size > limit) throw new ToolError(limit === MiB ? 'Use project_download_file for files over 1 MiB.' : 'File exceeds 100 MiB.')
  if (offset > size) throw new ToolError('Offset exceeds the file size.')
}

async function blobChunk(ctx, entry, offset, maxBytes, limit) {
  if (!entry.hash) throw new ToolError('Binary file unavailable in project history.')
  const request = History.promises.requestBlobWithProjectId
  const { contentLength: size } = await request(ctx.projectId, entry.hash, 'HEAD')
  checkSize(size, limit, offset)
  const end = Math.min(offset + maxBytes, size)
  const data = Buffer.alloc(end - offset)
  if (!data.length) return { data, size }

  // CE 6.4.x can ignore large Range offsets. Stream past the prefix in this
  // case, keeping only the requested bytes in memory.
  const range = end <= 10_000_000 ? 'bytes=' + offset + '-' + (end - 1) : ''
  const { stream, contentRange } = await request(ctx.projectId, entry.hash, 'GET', range)
  if (contentRange && contentRange !== 'bytes ' + offset + '-' + (end - 1) + '/' + size) {
    stream.destroy()
    throw new ToolError('Unexpected download range from project history.')
  }
  let skip = contentRange ? 0 : offset
  let copied = 0
  for await (const part of stream) {
    const start = Math.min(part.length, skip)
    skip -= start
    copied += part.copy(data, copied, start)
    if (copied === data.length) break
  }
  if (copied !== data.length) throw new ToolError('Incomplete download from project history.')
  return { data, size }
}

async function bytes(ctx, args, limit) {
  const { path, expectedFileId, expectedRevision, offset = 0, maxBytes = 65536 } = args
  if (offset > 0 && (!expectedFileId || !expectedRevision)) {
    throw new ToolError('Pass expectedFileId and expectedRevision on continuation requests.')
  }
  const entry = lookup(await tree(ctx), path, 'file', expectedFileId)
  const doc = entry.type === 'doc' ? await readDoc(ctx, entry) : null
  const revision = doc ? 'doc:' + doc.version : 'blob:' + entry.hash
  if (expectedRevision !== undefined && revision !== expectedRevision) {
    throw new ToolError('File changed. Start a new download at offset zero.')
  }
  let size, data
  if (doc) {
    const text = Buffer.from(doc.content)
    size = text.length
    checkSize(size, limit, offset)
    data = text.subarray(offset, offset + maxBytes)
  } else {
    ;({ size, data } = await blobChunk(ctx, entry, offset, maxBytes, limit))
  }
  const mimeType = doc ? 'text/plain' : mime.lookup(path) || 'application/octet-stream'
  return { ...describe(entry), data, sizeBytes: size, revision, mimeType }
}

async function download(ctx, args) {
  const { data, ...meta } = await bytes(ctx, args, MAX_DOWNLOAD)
  const offset = args.offset ?? 0
  const nextOffset = offset + data.length
  return { ...meta, offset, nextOffset, eof: nextOffset === meta.sizeBytes, contentBase64: data.toString('base64') }
}

async function load(ctx, args) {
  const { data, type, mimeType, fileId } = await bytes(ctx, { ...args, maxBytes: MiB }, MiB)
  if (type === 'doc') return { content: [{ type: 'text', text: data.toString() }] }
  const blob = data.toString('base64')
  if (inlineImages.has(mimeType)) return { content: [{ type: 'image', mimeType, data: blob }] }
  const uri = 'overleaf://project/' + ctx.projectId + '/file/' + fileId
  return { content: [{ type: 'resource', resource: { uri, mimeType, blob } }] }
}

function tool(description, properties, handler, required = Object.keys(properties)) {
  return {
    description, handler,
    inputSchema: { type: 'object', properties, required, additionalProperties: false },
  }
}

const path = { type: 'string', minLength: 1, maxLength: 1024, description: 'Project-relative path, e.g. chapters/intro.tex.' }
const content = { type: 'string', description: 'Complete UTF-8 text, including any final newline.' }
const id = { type: 'string', pattern: '^[0-9a-f]{24}$' }
const newName = { type: 'string', minLength: 1, maxLength: 149, description: 'New basename without a directory.' }
const expectedVersion = { type: 'integer', minimum: 0 }

export const tools = {
  project_list_files: tool('List files, folders, their IDs and the main file in this project.', {}, list),
  project_read_file: tool('Read current text and keep its documentId and version for editing.', { path }, read),
  project_load_file: tool(
    'Load a whole project file up to 1 MiB. Returns text, an inline image or an embedded resource such as a PDF.',
    { path, expectedFileId: id }, load, ['path']
  ),
  project_download_file: tool(
    'Download project files up to 100 MiB as Base64 chunks (default 64 KiB). Continue at nextOffset using fileId and revision as expectedFileId and expectedRevision until eof.',
    {
      path, expectedFileId: id, expectedRevision: { type: 'string', minLength: 1, maxLength: 128 },
      offset: { type: 'integer', minimum: 0, maximum: MAX_DOWNLOAD },
      maxBytes: { type: 'integer', minimum: 1, maximum: MiB },
    }, download, ['path']
  ),
  project_create_file: tool('Create a new editable document in an existing folder. Never overwrites.', { path, content }, create),
  project_write_file: tool(
    'Replace text only if documentId and version still match project_read_file. Re-read and merge on conflict.',
    { path, content, expectedDocumentId: id, expectedVersion }, mutate(write)
  ),
  project_create_folder: tool('Create one new folder in an existing directory.', { path }, create),
  project_rename_file: tool(
    'Rename within the same folder. Preserves the file ID, does not rewrite LaTeX references.',
    { path, newName, expectedFileId: id }, rename('file')
  ),
  project_rename_folder: tool(
    'Rename a folder within its parent. Preserves all descendants, does not rewrite LaTeX references.',
    { path, newName, expectedFolderId: id }, rename('folder')
  ),
  project_delete_file: tool(
    'Delete the current file including any newer edits. Supply expectedFileId from the listing or its legacy alias expectedDocumentId. Protects the main file.',
    { path, expectedFileId: id, expectedDocumentId: id }, remove('file'), ['path']
  ),
  project_delete_folder: tool(
    'Delete a folder by ID. Nonempty folders require recursive=true to delete all current descendants. Protects the project root and main file.',
    { path, expectedFolderId: id, recursive: { type: 'boolean', default: false } },
    remove('folder'), ['path', 'expectedFolderId']
  ),
  project_set_main_file: tool(
    'Set the existing text document used for future compiles. Does not start a compile.',
    { path, expectedDocumentId: id }, mutate(setMain)
  ),
}
