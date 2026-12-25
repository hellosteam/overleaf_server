import { randomUUID } from 'node:crypto'
import { mkdtemp, open, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ToolError } from './errors.mjs'
import { checkUploadPath, uploadFile } from './files.mjs'
import { compileTools } from './compile.mjs'

const CHUNK = 1024 * 1024
const MAX_FILE = 100 * CHUNK
const IDLE_MS = 15 * 60 * 1000
const uploads = new Map()

function decode(contentBase64) {
  const data = Buffer.from(contentBase64, 'base64')
  if (data.length > CHUNK || data.toString('base64') !== contentBase64) {
    throw new ToolError('Use canonical padded Base64 for at most 1 MiB of bytes.')
  }
  return data
}

async function release(upload) {
  clearTimeout(upload.timer)
  uploads.delete(upload.uploadId)
  try {
    await upload.handle?.close()
  } finally {
    if (upload.dir) await rm(upload.dir, { recursive: true, force: true })
  }
}

function armExpiry(upload) {
  const delay = Math.max(1, upload.expiresAt - Date.now())
  upload.timer = setTimeout(() => {
    release(upload).catch(() => console.warn('MCP temporary upload cleanup failed'))
  }, delay).unref()
}

function progress({ uploadId, sizeBytes, nextOffset, expiresAt }) {
  return {
    uploadId, sizeBytes, nextOffset, chunkSizeBytes: CHUNK,
    expiresAt: new Date(expiresAt).toISOString(),
  }
}

async function begin(ctx, { path, sizeBytes }) {
  await checkUploadPath(ctx, path)
  const active = [...uploads.values()]
  if (
    active.length >= 16 ||
    active.filter(u => u.projectId === ctx.projectId).length >= 4 ||
    active.reduce((sum, u) => sum + u.sizeBytes, sizeBytes) > 512 * CHUNK
  ) {
    throw new ToolError('Too many active uploads. Complete or cancel one first.')
  }
  const upload = {
    projectId: ctx.projectId, userId: ctx.userId, tokenId: ctx.tokenId,
    uploadId: randomUUID(), path, sizeBytes, nextOffset: 0, busy: true,
  }
  uploads.set(upload.uploadId, upload)
  try {
    // Project paths are used only with Overleaf, never to name local files.
    upload.dir = await mkdtemp(join(tmpdir(), 'overleaf-mcp-upload-'))
    upload.fsPath = join(upload.dir, 'payload')
    upload.handle = await open(upload.fsPath, 'wx+', 0o600)
    upload.busy = false
    upload.expiresAt = Date.now() + IDLE_MS
    armExpiry(upload)
    return progress(upload)
  } catch (err) {
    await release(upload)
    throw err
  }
}

async function withUpload(ctx, uploadId, operation) {
  const upload = uploads.get(uploadId)
  if (!upload || upload.projectId !== ctx.projectId ||
      upload.userId !== ctx.userId || upload.tokenId !== ctx.tokenId ||
      upload.expiresAt <= Date.now()) {
    throw new ToolError('Upload not found or expired.')
  }
  if (upload.busy) throw new ToolError('Wait for the previous upload call to finish.')
  upload.busy = true
  clearTimeout(upload.timer)
  try {
    return await operation(upload)
  } finally {
    upload.busy = false
    if (uploads.has(uploadId)) armExpiry(upload)
  }
}

async function append(ctx, { uploadId, offset, contentBase64 }) {
  const data = decode(contentBase64)
  return withUpload(ctx, uploadId, async upload => {
    const end = offset + data.length
    if (!data.length || offset > upload.nextOffset || end > upload.sizeBytes) {
      throw new ToolError('Invalid chunk. Use a nonempty chunk at nextOffset within sizeBytes.')
    }
    if (offset < upload.nextOffset) {
      // A lost response may cause a retry. Never replace confirmed bytes.
      if (end > upload.nextOffset) throw new ToolError('Overlapping chunk.')
      const old = Buffer.alloc(data.length)
      const { bytesRead } = await upload.handle.read(old, 0, old.length, offset)
      if (bytesRead !== old.length || !data.equals(old)) {
        throw new ToolError('Previously accepted bytes differ at this offset.')
      }
    } else {
      let written = 0
      while (written < data.length) {
        const { bytesWritten } = await upload.handle.write(
          data, written, data.length - written, offset + written
        )
        if (!bytesWritten) throw new ToolError('Could not write the upload chunk.')
        written += bytesWritten
      }
      upload.nextOffset = end
    }
    upload.expiresAt = Date.now() + IDLE_MS
    return progress(upload)
  })
}

async function complete(ctx, { uploadId }) {
  return withUpload(ctx, uploadId, async upload => {
    if (upload.nextOffset !== upload.sizeBytes) {
      throw new ToolError('Upload incomplete. Continue at nextOffset.')
    }
    try {
      await upload.handle.truncate(upload.sizeBytes)
      await upload.handle.close()
      upload.handle = null
      // uploadFile rechecks the destination before importing the staged file.
      return await uploadFile(ctx, upload.path, { fsPath: upload.fsPath }, false)
    } finally {
      await release(upload)
    }
  })
}

async function cancel(ctx, { uploadId }) {
  return withUpload(ctx, uploadId, async upload => {
    await release(upload)
    return { uploadId, cancelled: true }
  })
}

function tool(description, properties, handler) {
  return {
    description, handler,
    inputSchema: {
      type: 'object', properties, additionalProperties: false,
      required: Object.keys(properties),
    },
  }
}

const path = { type: 'string', minLength: 1, maxLength: 1024, description: 'Project destination including filename.' }
const uploadId = { type: 'string', minLength: 1, maxLength: 64 }
const size = { type: 'integer', minimum: 0, maximum: MAX_FILE }
const contentBase64 = { type: 'string', maxLength: 4 * Math.ceil(CHUNK / 3) }

export const tools = {
  project_upload_file: tool(
    'Create a new file in an existing folder. Supply up to 1 MiB as standard padded Base64, without a data URL prefix. Never overwrites.',
    { path, contentBase64 },
    async (ctx, args) => uploadFile(ctx, args.path, decode(args.contentBase64), false)
  ),
  project_begin_upload: tool(
    'Begin a new upload up to 100 MiB. Supply the exact byte size. Send chunks at nextOffset, then complete. Expires after 15 idle minutes.',
    { path, sizeBytes: size }, begin
  ),
  project_upload_chunk: tool(
    'Append up to 1 MiB at nextOffset as padded Base64. Retrying identical bytes is safe.',
    { uploadId, offset: size, contentBase64: { ...contentBase64, minLength: 4 } }, append
  ),
  project_complete_upload: tool(
    'Create the file after all declared bytes arrive. Never overwrites. Check the project tree if the result is uncertain.',
    { uploadId }, complete
  ),
  project_cancel_upload: tool(
    'Discard one unfinished upload. Leaves project files untouched.',
    { uploadId }, cancel
  ),
  ...compileTools,
}
