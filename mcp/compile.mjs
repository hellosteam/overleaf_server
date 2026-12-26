import { randomUUID } from 'node:crypto'
import { StringDecoder } from 'node:string_decoder'
import Settings from '@overleaf/settings'
import CompileManager from '../Features/Compile/CompileManager.mjs'
import ClsiManager from '../Features/Compile/ClsiManager.mjs'
import { getFilePath, getOutputFileURL } from '../Features/Compile/ClsiURLHelpers.mjs'
import { ToolError } from './errors.mjs'

const jobs = new Map()
const MAX_JOBS = 128
const RETAIN_MS = 30 * 60 * 1000
const MAX_LOG = 64 * 1024
const MAX_CHUNK = 1024 * 1024

// One sweeper for all builds. A timer per build would hold the web request
// context (and possibly a large request body) long after serving the client.
setInterval(() => {
  for (const [id, job] of jobs) {
    if (job.expiresAt <= Date.now()) jobs.delete(id)
  }
}, 30_000).unref()

function owns(ctx, job) {
  return job.projectId === ctx.projectId && job.userId === ctx.userId &&
    job.tokenId === ctx.tokenId
}

function diagnostic(line) {
  const match = /^(.{1,300}):(\d{1,9}):\s*(.+)$/.exec(line)
  const message = match?.[3] ?? line
  const warning = /^(?:LaTeX|Package \S+|Class \S+|pdfTeX|LuaTeX).*?warning\b/i.test(message)
  if (!match && !warning && !/^! |^(?:Emergency stop|Fatal error|LaTeX Error)\b/.test(line)) return
  return {
    severity: warning ? 'warning' : 'error',
    message: message.slice(0, 512),
    ...(match && { file: match[1], line: Number(match[2]) }),
  }
}

// Keep the log tail, but retain diagnostics from earlier in long builds too.
async function readLog(stream, diagnostics) {
  let bytes = 0
  let tail = Buffer.alloc(0)
  let pending = ''
  let warnings = 0
  const decoder = new StringDecoder('utf8')
  function capture(line) {
    if (diagnostics.length >= 40) return
    const issue = diagnostic(line.slice(0, 1024))
    if (!issue) return
    // Leave room for fatal errors even when a package emits many warnings.
    if (issue.severity === 'warning' && ++warnings > 10) return
    diagnostics.push(issue)
  }
  for await (const chunk of stream) {
    const block = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    bytes += block.length
    tail = block.length >= MAX_LOG
      ? block.subarray(-MAX_LOG)
      : Buffer.concat([tail.subarray(block.length - MAX_LOG), block])
    if (diagnostics.length >= 40) continue
    const lines = (pending + decoder.write(block)).split(/\r?\n/)
    pending = lines.pop().slice(0, 1024)
    for (const line of lines) {
      capture(line)
      if (diagnostics.length >= 40) break
    }
  }
  capture(pending + decoder.end())
  // Skip split UTF-8 continuation bytes at the start of a truncated tail.
  const truncated = bytes > MAX_LOG
  while (truncated && (tail[0] & 0xc0) === 0x80) tail = tail.subarray(1)
  return { text: tail.toString('utf8'), sizeBytes: bytes, truncated, tail: truncated }
}

function outputPath(projectId, buildId, file, clsiServerId) {
  const path = getFilePath(projectId, null, buildId, file)
  return clsiServerId ? path + '?clsiserverid=' + encodeURIComponent(clsiServerId) : path
}

async function compile(job) {
  const { projectId, userId, jobId } = job
  // Community Edition uses a synchronous CLSI request. Run it in the background
  // and retain only the caller's job metadata and a bounded copy of output.log.
  const result = await CompileManager.promises.compile(projectId, userId, {
    fileLineErrors: true, isAutoCompile: false, stopOnFirstError: false,
  })
  const { clsiServerId, buildId, validationProblems } = result
  const files = result.outputFiles ?? []
  const pdf = files.find(f => f.path === 'output.pdf')
  const log = files.find(f => f.path === 'output.log')
  const info = {
    status: 'completed',
    compileStatus: result.status || result.message || 'unavailable',
    diagnostics: [],
  }
  if (validationProblems) info.validationProblems = validationProblems
  // Only same-origin, authenticated browser routes are returned, never CLSI URLs.
  if (pdf && (pdf.build ?? buildId)) {
    // Keep the exact build on the server. Clients can't select a CLSI host,
    // user, filename or arbitrary build, even after another compile finishes.
    job.pdfBuild = { buildId: pdf.build ?? buildId, clsiServerId }
    info.downloadPath = `/mcp/${projectId}/builds/${jobId}/output.pdf`
    info.pdfUrl = '/download' + outputPath(
      projectId, pdf.build ?? buildId, 'output.pdf', clsiServerId
    )
  }
  if (log) {
    const logBuild = log.build ?? buildId
    info.logUrl = outputPath(projectId, logBuild, 'output.log', clsiServerId)
    try {
      const stream = await ClsiManager.promises.getOutputFileStream(
        projectId, Settings.disablePerUserCompiles ? null : userId,
        clsiServerId ?? undefined, logBuild, 'output.log'
      )
      info.log = await readLog(stream, info.diagnostics)
    } catch (err) {
      console.warn('[project-mcp] log unavailable', err?.name, err?.code)
      info.logError = 'Unable to read the compiler log. Open logUrl while signed in.'
    }
  }
  return info
}

function response(job, includeLog = false) {
  if (!job.result) return { jobId: job.jobId, status: 'running', pollAfterMs: 1500 }
  const { log, ...info } = job.result
  return { jobId: job.jobId, ...info, ...(includeLog && { log: log ?? null }) }
}

async function start(ctx) {
  const active = [...jobs.values()].find(j => j.projectId === ctx.projectId && !j.result)
  if (active) {
    if (owns(ctx, active)) return response(active)
    throw new ToolError('Another build is running for this project. Try again later.')
  }
  if (jobs.size >= MAX_JOBS) {
    const oldest = [...jobs.values()].find(j => j.result)
    if (!oldest) throw new ToolError('Compilation queue full. Try again later.')
    jobs.delete(oldest.jobId)
  }
  const job = {
    jobId: randomUUID(), projectId: ctx.projectId, userId: ctx.userId, tokenId: ctx.tokenId,
  }
  jobs.set(job.jobId, job)
  compile(job).then(result => {
    job.result = result
  }).catch(err => {
    console.warn('[project-mcp] compile failed', err?.name, err?.code)
    job.result = {
      status: 'failed', compileStatus: 'unavailable',
      diagnostics: [{ severity: 'error', message: 'Compile request failed. Check Overleaf web and CLSI logs.' }],
    }
  }).finally(() => {
    job.expiresAt = Date.now() + RETAIN_MS
  })
  return response(job)
}

function lookup(ctx, jobId) {
  const job = jobId
    ? jobs.get(jobId)
    : [...jobs.values()].reverse().find(j => owns(ctx, j))
  if (!job || !owns(ctx, job) || job.expiresAt <= Date.now()) {
    throw new ToolError('Compilation job not found or expired.')
  }
  return job
}

// Fetch a single range from the same immutable build as the full HTTP download.
// Do not buffer or retain an entire PDF in the web process.
export async function openCompiledPdf(ctx, jobId, range) {
  const job = lookup(ctx, jobId)
  if (!job.result) throw new ToolError('Compilation is still running. Poll project_get_compile_status first.')
  if (!job.pdfBuild?.buildId) throw new ToolError('No PDF was produced. Check project_get_compile_log.')
  const { buildId, clsiServerId } = job.pdfBuild
  const url = getOutputFileURL(
    job.projectId, Settings.disablePerUserCompiles ? null : job.userId,
    buildId, 'output.pdf', clsiServerId ?? undefined
  )
  const headers = { 'Accept-Encoding': 'identity' }
  if (range) headers.Range = `bytes=${range.offset}-${range.offset + range.maxBytes - 1}`
  let response
  try {
    response = await fetch(url, { headers, redirect: 'error', signal: AbortSignal.timeout(60_000) })
    if (response.status === 416) throw new ToolError('Offset is outside this PDF.')
    if (response.status === 404 || response.status === 410) {
      throw new ToolError('The PDF is no longer available. Run project_compile_pdf again.')
    }
    const length = Number(response.headers.get('content-length'))
    if (!response.body || response.headers.get('content-type')?.split(';')[0] !== 'application/pdf' ||
        !Number.isSafeInteger(length) || length <= 0) {
      throw new ToolError('No valid PDF is available for this build. Try recompiling.')
    }
    if (!range && response.status === 200) return { response, sizeBytes: length }
    if (range && response.status === 206) {
      const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get('content-range'))
      const sizeBytes = Number(match?.[3])
      if (Number.isSafeInteger(sizeBytes) && Number(match[1]) === range.offset &&
          Number(match[2]) === range.offset + length - 1 &&
          length === Math.min(range.maxBytes, sizeBytes - range.offset)) {
        return { response, sizeBytes, downloadPath: job.result.downloadPath }
      }
    }
    throw new ToolError('Unexpected PDF response. Check the build and try again.')
  } catch (error) {
    await response?.body?.cancel().catch(() => {})
    if (error instanceof ToolError) throw error
    throw new ToolError('Could not fetch the compiled PDF. Try again or recompile.')
  }
}

async function downloadPdf(ctx, { jobId, offset = 0, maxBytes = 65536 }) {
  const { response, sizeBytes, downloadPath } = await openCompiledPdf(ctx, jobId, { offset, maxBytes })
  const data = await response.bytes().catch(() => null)
  if (!data || data.length !== Math.min(maxBytes, sizeBytes - offset)) {
    throw new ToolError('Incomplete PDF chunk. Retry at the same offset.')
  }
  const nextOffset = offset + data.length
  return {
    jobId, fileName: 'output.pdf', mimeType: 'application/pdf', sizeBytes,
    offset, nextOffset, eof: nextOffset === sizeBytes, downloadPath,
    contentBase64: Buffer.from(data).toString('base64'),
  }
}

const jobId = { type: 'string', minLength: 1, maxLength: 64 }
const jobSchema = { type: 'object', properties: { jobId }, additionalProperties: false }

export const compileTools = {
  project_compile_pdf: {
    description: 'Start a PDF build using the project main file and compiler. Poll project_get_compile_status with the returned jobId.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    handler: start,
  },
  project_get_compile_status: {
    description: 'Poll until completed or failed. Inspect compileStatus and diagnostics. When downloadPath is present, use project_download_pdf or GET that path with the same Bearer token. pdfUrl is for signed-in browsers.',
    inputSchema: { ...jobSchema, required: ['jobId'] },
    handler: async (ctx, args) => response(lookup(ctx, args.jobId)),
  },
  project_get_compile_log: {
    description: 'Read diagnostics and up to 64 KiB of compiler log. Omit jobId for this connection’s latest build. logUrl requires a signed-in browser.',
    inputSchema: jobSchema,
    handler: async (ctx, args) => response(lookup(ctx, args.jobId), true),
  },
  project_download_pdf: {
    description: 'Download output.pdf from a completed project_compile_pdf job with this token. Decode each contentBase64 chunk separately, append bytes, then continue at nextOffset until eof. Default 64 KiB, maximum 1 MiB per chunk. No browser session required.',
    inputSchema: {
      type: 'object', additionalProperties: false, required: ['jobId'],
      properties: {
        jobId, offset: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER - MAX_CHUNK },
        maxBytes: { type: 'integer', minimum: 1, maximum: MAX_CHUNK },
      },
    },
    handler: downloadPdf,
  },
}
