// Apply a version-specific overlay to this container only. Never edit a bind-mounted project.
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import pug from 'pug'

const server = fileURLToPath(new URL('../infrastructure/Server.mjs', import.meta.url))
const editor = fileURLToPath(new URL('../../views/project/ide-react.pug', import.meta.url))

function insertOnce(source, anchor, addition) {
  if (source.includes(addition)) return source
  if (source.split(anchor).length !== 2) {
    throw new Error('Unsupported Overleaf web layout. Disable OVERLEAF_MCP_ENABLED or use CE 6.4.1.')
  }
  return source.replace(anchor, () => addition + '\n' + anchor)
}

let app = readFileSync(server, 'utf8')
// Authenticate bearer requests before reading their upload bodies. The token
// management routes use the normal web router, including session and CSRF.
app = insertOnce(app, 'app.use(bodyParser.urlencoded(', `if (Settings.enabledServices.includes('web')) {
  const { mountTransport } = await import('../Mcp/router.mjs')
  mountTransport(app)
}`)
app = insertOnce(app, '  app.use(webRouter)', `  const { mountEditor } = await import('../Mcp/router.mjs')
  mountEditor(webRouter)`)

const view = insertOnce(readFileSync(editor, 'utf8'), 'block append meta\n',
  "block append head-scripts\n\tlink(rel='stylesheet', href='/project-mcp/editor.css')\n\tscript(defer, nonce=scriptNonce, src='/project-mcp/editor.js')\n")
const compiled = pug.compileClient(view, {
  filename: editor, doctype: 'html', compileDebug: false, inlineRuntimeFunctions: false, module: true,
})
writeFileSync(editor, view)
writeFileSync(editor.replace(/\.pug$/, '.js'), compiled)
writeFileSync(server, app)
