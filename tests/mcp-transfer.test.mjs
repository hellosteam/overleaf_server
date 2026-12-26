// Run with Node 24 on Linux. Stub only the Overleaf services external to the
// toolkit. Chunk writes, reads, retry handling and cleanup use real files.
import assert from 'node:assert/strict'
import { readFile, stat } from 'node:fs/promises'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import { Readable } from 'node:stream'
import { setImmediate } from 'node:timers/promises'

const modules = {
  './files.mjs': 'export const { checkUploadPath, uploadFile } = globalThis.overleafTest',
  '@overleaf/settings': 'export default { disablePerUserCompiles: false }',
  '../Features/Compile/CompileManager.mjs': 'export default { promises: globalThis.overleafTest }',
  '../Features/Compile/ClsiManager.mjs': 'export default { promises: globalThis.overleafTest }',
  '../Features/Compile/ClsiURLHelpers.mjs': 'export const { getFilePath, getOutputFileURL } = globalThis.overleafTest',
}
const files = new Map()
let tempPath, build
globalThis.overleafTest = {
  async checkUploadPath(ctx, name) {
    assert(!files.has(name), 'destination already exists')
  },
  async uploadFile(ctx, name, input, overwrite) {
    assert.equal(overwrite, false)
    assert(!files.has(name), 'destination already exists')
    tempPath = input.fsPath
    files.set(name, tempPath ? await readFile(tempPath) : input)
    return { path: name }
  },
  async compile(project, user, options) {
    assert.equal(options.fileLineErrors, true)
    return build
  },
  getFilePath(project, user, id, path) {
    return '/project/' + project + '/build/' + id + '/output/' + path
  },
  getOutputFileURL(project, user, id, path, host) {
    assert.deepEqual([project, user, id, path, host], ['project', 'owner', 'pdf-build', 'output.pdf', 'shard'])
    return new URL('https://example.invalid/pdf-build/output.pdf')
  },
  async getOutputFileStream(project, user, host, id, path) {
    assert.deepEqual([project, user, host, id, path], ['project', 'owner', undefined, 'a-b', 'output.log'])
    const line = Buffer.from('./示例.tex:8: Undefined control sequence.\n')
    return Readable.from([
      line.subarray(0, 3), line.subarray(3),
      'LaTeX Warning: check your references\n'.repeat(50),
      'x'.repeat(70000), '\n! Missing $ inserted.\n',
    ])
  },
}
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (!Object.hasOwn(modules, specifier)) return next(specifier, context)
    return { url: 'data:text/javascript,' + encodeURIComponent(modules[specifier]), shortCircuit: true }
  },
})
const { tools } = await import('../mcp/transfer.mjs')
hooks.deregister()
delete globalThis.overleafTest

const owner = { projectId: 'project', userId: 'owner', tokenId: 'token' }
const call = (name, args = {}, ctx = owner) => tools['project_' + name].handler(ctx, args)
const other = { ...owner, tokenId: 'different' }

test('small files require canonical Base64 and reject decoded bytes over the limit', async () => {
  const path = 'small.png'
  for (const contentBase64 of ['A=AA', 'Zg', 'Zh==', ' Zg==', Buffer.alloc(1048577).toString('base64')]) {
    await assert.rejects(call('upload_file', { path, contentBase64 }), /Base64/)
  }
  await call('upload_file', { path, contentBase64: 'AP8=' })
  assert.deepEqual(files.get(path), Buffer.from([0, 255]))
  await assert.rejects(call('begin_upload', { path, sizeBytes: 2 }), /already exists/)
})

test('offsets and retries preserve bytes, isolate connections, publish once and clean up', async () => {
  const path = 'figures/large.png'
  const data = Buffer.alloc(1048576, 0xff)
  const { uploadId, nextOffset, chunkSizeBytes } = await call('begin_upload', { path, sizeBytes: data.length + 1 })
  assert.equal(nextOffset, 0)
  assert.equal(chunkSizeBytes, data.length)
  const args = { uploadId, offset: 0, contentBase64: data.toString('base64') }
  await assert.rejects(call('upload_chunk', args, other), /not found/)
  await assert.rejects(call('upload_chunk', { ...args, offset: 1 }), /Invalid chunk/)
  assert.equal((await call('upload_chunk', args)).nextOffset, data.length)
  assert.equal((await call('upload_chunk', args)).nextOffset, data.length)
  await assert.rejects(call('upload_chunk', { ...args, contentBase64: 'AA==' }), /differ/)
  await assert.rejects(call('complete_upload', { uploadId }), /incomplete/)
  assert(!files.has(path))
  await call('upload_chunk', { uploadId, offset: data.length, contentBase64: 'QQ==' })
  await assert.rejects(call('complete_upload', { uploadId }, other), /not found/)
  await call('complete_upload', { uploadId })
  assert.deepEqual(files.get(path), Buffer.concat([data, Buffer.from('A')]))
  await assert.rejects(stat(tempPath), { code: 'ENOENT' })
  await assert.rejects(call('complete_upload', { uploadId }), /not found/)
})

test('cancellation, zero-byte uploads, and conflicting destinations', async () => {
  const args = { path: 'empty.tex', sizeBytes: 0 }
  const first = await call('begin_upload', args)
  await assert.rejects(call('cancel_upload', first, other), /not found/)
  await call('cancel_upload', first)
  await assert.rejects(call('complete_upload', first), /not found/)
  assert(!files.has(args.path))
  const second = await call('begin_upload', args)
  const third = await call('begin_upload', args)
  await call('complete_upload', second)
  assert.equal(files.get(args.path).length, 0)
  await assert.rejects(call('complete_upload', third), /already exists/)
})

test('MCP jobs are asynchronous and expose only authenticated output paths and bounded logs', async () => {
  const ready = Promise.withResolvers()
  build = ready.promise
  const { jobId, status } = await call('compile_pdf')
  assert.equal(status, 'running')
  await assert.rejects(call('download_pdf', { jobId }), /still running/)
  assert.equal((await call('compile_pdf')).jobId, jobId)
  await assert.rejects(call('get_compile_status', { jobId }, other), /not found/)
  await assert.rejects(call('get_compile_log', {}, other), /not found/)
  ready.resolve({
    status: 'success', buildId: 'a-b',
    outputFiles: [{ path: 'output.pdf' }, { path: 'output.log' }],
  })
  await setImmediate()
  const result = await call('get_compile_status', { jobId })
  assert.equal(result.status, 'completed')
  assert.equal(result.compileStatus, 'success')
  assert.equal(result.pdfUrl, '/download/project/project/build/a-b/output/output.pdf')
  assert.equal(result.downloadPath, '/mcp/project/builds/' + jobId + '/output.pdf')
  assert.equal(result.logUrl, '/project/project/build/a-b/output/output.log')
  assert(!result.log)
  const { log, diagnostics } = await call('get_compile_log')
  assert.equal(Buffer.byteLength(log.text), 65536)
  assert(log.truncated && log.tail)
  assert.equal(diagnostics[0].line, 8)
  assert.equal(diagnostics[0].file, './示例.tex')
  assert.match(diagnostics.at(-1).message, /Missing/)
})

test('PDF chunks are pinned to the requested job and never expose the CLSI address', async t => {
  build = { status: 'success', buildId: 'fallback', clsiServerId: 'shard',
    outputFiles: [{ path: 'output.pdf', build: 'pdf-build' }] }
  const { jobId } = await call('compile_pdf')
  await setImmediate()
  build = { status: 'failure', outputFiles: [] }
  const later = await call('compile_pdf')
  await setImmediate()
  const args = { jobId, offset: 4, maxBytes: 12 }
  const request = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url.pathname, '/pdf-build/output.pdf')
    assert.equal(options.headers.Range, 'bytes=4-15')
    assert.equal(options.redirect, 'error')
    return new Response('123', { status: 206, headers: {
      'content-type': 'application/pdf', 'content-range': 'bytes 4-6/7', 'content-length': '3',
    } })
  })
  await assert.rejects(call('download_pdf', args, other), /not found/)
  await assert.rejects(call('download_pdf', args, { ...owner, projectId: 'elsewhere' }), /not found/)
  await assert.rejects(call('download_pdf', later), /No PDF/)
  assert.equal(request.mock.callCount(), 0)
  const result = await call('download_pdf', args)
  assert.equal(result.nextOffset, 7)
  assert.equal(result.eof, true)
  assert.equal(result.contentBase64, 'MTIz')
  assert.equal(result.downloadPath, '/mcp/project/builds/' + jobId + '/output.pdf')
  assert(!JSON.stringify(result).includes('example.invalid'))

  request.mock.mockImplementation(async () => new Response(null, { status: 404 }))
  await assert.rejects(call('download_pdf', args), /no longer available/)
  request.mock.mockImplementation(async () => new Response('123', { status: 206, headers: {
    'content-type': 'application/pdf', 'content-range': 'bytes 0-2/7', 'content-length': '3',
  } }))
  await assert.rejects(call('download_pdf', args), /Unexpected/)
})

test('missing main file and backend errors are visible without leaking internal details', async () => {
  build = { status: 'validation-problems', validationProblems: { mainFile: 'missing' } }
  const { jobId } = await call('compile_pdf')
  await setImmediate()
  assert.equal((await call('get_compile_status', { jobId })).validationProblems.mainFile, 'missing')
  build = Promise.reject(new Error('sensitive internal URL'))
  await call('compile_pdf')
  await setImmediate()
  const result = await call('get_compile_log')
  assert.equal(result.status, 'failed')
  assert(!JSON.stringify(result).includes('sensitive'))
})
