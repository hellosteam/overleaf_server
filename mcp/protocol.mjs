import Ajv from 'ajv'
import { ToolError } from './errors.mjs'

export const versions = ['2025-11-25', '2025-06-18', '2025-03-26']
const readOnly = new Set([
  'project_list_files', 'project_read_file', 'project_load_file', 'project_download_file',
  'project_get_compile_status', 'project_get_compile_log', 'project_download_pdf',
])
const destructive = new Set([
  'project_delete_file', 'project_delete_folder', 'project_write_file', 'project_rename_file',
  'project_rename_folder', 'project_upload_file', 'project_complete_upload', 'project_set_main_file',
])

// Keep path lookup + mutation ordered even when multiple clients share a project.
// Native editor operations still use Overleaf's own locking and document versions.
const queues = new Map()
export async function inOrder(key, fn) {
  const prior = queues.get(key)
  const work = (prior || Promise.resolve()).then(fn, fn)
  queues.set(key, work)
  try {
    return await work
  } finally {
    if (queues.get(key) === work) queues.delete(key)
  }
}

function reply(id, result) {
  return { jsonrpc: '2.0', id, result }
}
function error(id, code, message) {
  return { jsonrpc: '2.0', id, error: { code, message } }
}
function record(x) {
  return x !== null && typeof x === 'object' && !Array.isArray(x)
}

export function createDispatcher(definitions) {
  const ajv = new Ajv({ ownProperties: true, strict: false })
  const entries = new Map()
  const tools = []
  for (const [name, { description, inputSchema, handler }] of Object.entries(definitions)) {
    const schema = { additionalProperties: false, ...inputSchema }
    entries.set(name, { validate: ajv.compile(schema), handler })
    tools.push({
      name, description, inputSchema: schema,
      annotations: {
        readOnlyHint: readOnly.has(name), destructiveHint: destructive.has(name),
        openWorldHint: false,
      },
    })
  }

  return async function dispatch(ctx, message) {
    if (!record(message) || message.jsonrpc !== '2.0') return error(null, -32600, 'Invalid request')
    const { id, method, params = {} } = message
    if (id !== undefined && typeof id !== 'string' && !Number.isSafeInteger(id)) {
      return error(null, -32600, 'Invalid request id')
    }
    // Stateless Streamable HTTP never sends requests to clients. Acknowledge
    // notifications without executing any tool (or delivering an RPC reply).
    if (id === undefined && typeof method === 'string') return null
    if (method === undefined && id !== undefined && ('result' in message || 'error' in message)) return null
    if (typeof method !== 'string') return error(id ?? null, -32600, 'Invalid request')
    if (!record(params)) return error(id, -32602, 'Expected named parameters')
    if (method === 'initialize') {
      return reply(id, {
        protocolVersion: versions.includes(params.protocolVersion) ? params.protocolVersion : versions[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'overleaf-project', version: '1.0.0' },
        instructions: 'This connection is limited to one Overleaf project. List paths before editing. Use expectedVersion for edits. Confirm deletions with the user.',
      })
    }
    if (method === 'ping') return reply(id, {})
    if (method === 'tools/list') return reply(id, { tools })
    if (method !== 'tools/call') return error(id, -32601, 'Method not found')
    const { name, arguments: args = {} } = params
    const tool = entries.get(name)
    if (!tool) return error(id, -32602, 'Unknown tool')
    if (!record(args) || !tool.validate(args)) {
      const detail = record(args) ? ajv.errorsText(tool.validate.errors) : 'Expected an object'
      return error(id, -32602, 'Invalid tool arguments: ' + detail)
    }
    try {
      const run = async () => {
        if (!readOnly.has(name) && ctx.authorized && !(await ctx.authorized())) {
          throw new ToolError('授权已失效，请重新连接。')
        }
        return tool.handler(ctx, args)
      }
      const result = readOnly.has(name) ? await run() : await inOrder(ctx.projectId, run)
      if (Array.isArray(result?.content)) return reply(id, result)
      const output = record(result) ? result : { result }
      return reply(id, { content: [{ type: 'text', text: JSON.stringify(output) }], structuredContent: output })
    } catch (err) {
      if (!(err instanceof ToolError)) console.error('[project-mcp]', name, err.name, err.code || '', err.stack?.split('\n').find(line => line.includes('/Mcp/'))?.trim())
      const text = err instanceof ToolError ? err.message : 'Overleaf 无法完成操作，请检查项目状态或服务日志。'
      return reply(id, { isError: true, content: [{ type: 'text', text }] })
    }
  }
}
