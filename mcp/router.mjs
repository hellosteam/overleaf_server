import { createHash, randomBytes } from 'node:crypto'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'
import express from 'express'
import { db, ObjectId, getCollectionInternal } from '../infrastructure/mongodb.mjs'
import { RateLimiter } from '../infrastructure/RateLimiter.mjs'
import { getRawReqInput } from '../infrastructure/Validation.mjs'
import SessionManager from '../Features/Authentication/SessionManager.mjs'
import { createDispatcher, versions, inOrder } from './protocol.mjs'
import { activeExpiry, tokenExpiry } from './expiry.mjs'
import { tools as files } from './files.mjs'
import { tools as transfers } from './transfer.mjs'
import { openCompiledPdf } from './compile.mjs'
import { ToolError } from './errors.mjs'

const tokenPath = '/project/:projectId/mcp/tokens'
const validId = /^[a-f0-9]{24}$/
const dispatch = createDispatcher({ ...files, ...transfers })
const digest = token => createHash('sha256').update(token).digest('hex')
const rpcLimit = new RateLimiter('project-mcp', { points: 600, duration: 60 })
const compileLimit = new RateLimiter('project-mcp-compile', { points: 20, duration: 60 })
const issueLimit = new RateLimiter('project-mcp-issue', { points: 30, duration: 60 })
let collectionPromise

async function collection() {
  if (!collectionPromise) {
    collectionPromise = (async () => {
      const tokens = await getCollectionInternal('projectMcpTokens')
      await tokens.createIndex({ digest: 1 }, { unique: true })
      await tokens.createIndex({ projectId: 1, userId: 1 })
      await tokens.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 })
      return tokens
    })().catch(err => { collectionPromise = undefined; throw err })
  }
  return collectionPromise
}

async function isOwner(projectId, userId) {
  if (!validId.test(projectId) || !validId.test(userId)) return false
  const uid = new ObjectId(userId)
  const projection = { _id: 1 }
  const [user, project] = await Promise.all([
    db.users.findOne({ _id: uid, suspended: { $ne: true } }, { projection }),
    db.projects.findOne({
      _id: new ObjectId(projectId), owner_ref: uid, trashed: { $ne: uid },
      workspaceTrashed: null, deletedByExternalDataSource: { $ne: true },
    }, { projection }),
  ])
  return Boolean(user && project)
}

function safeRoute(handler) {
  return (req, res, next) => {
    res.set('Cache-Control', 'no-store')
    handler(req, res, next).catch(err => {
      if (res.headersSent) return
      if (err?.msBeforeNext > 0) {
        res.set('Retry-After', String(Math.ceil(err.msBeforeNext / 1000)))
        return res.status(429).json({ error: '请求过于频繁，请稍后重试。' })
      }
      // Never log Authorization, the request body, document paths or credentials.
      console.error('[project-mcp] request failed', err?.name, err?.code)
      res.status(500).json({ error: 'MCP 服务暂时不可用。' })
    })
  }
}

function publicToken({ _id, name, createdAt, expiresAt }) {
  return { id: _id.toString(), name, createdAt, expiresAt }
}

async function manage(req, res) {
  const { params: { projectId, id }, body } = getRawReqInput(req)
  const userId = SessionManager.getLoggedInUserId(req.session)?.toString()
  if (!userId || !(await isOwner(projectId, userId))) {
    return res.status(403).json({ error: '只有项目所有者可以管理 MCP 令牌。' })
  }
  const tokens = await collection()
  const filter = { projectId, userId }
  if (id !== undefined && !validId.test(id)) {
    return res.status(400).json({ error: '无效的令牌编号。' })
  }
  if (req.method === 'DELETE') {
    await tokens.deleteOne({ _id: new ObjectId(id), ...filter })
    return res.sendStatus(204)
  }
  if (req.method === 'GET' || req.method === 'HEAD') {
    const items = await tokens.find({ ...filter, ...activeExpiry() }, { projection: { digest: 0 } })
      .sort({ createdAt: -1 }).toArray()
    return res.json({ canManage: true, tokens: items.map(publicToken) })
  }
  const now = new Date()
  let expiresAt
  try {
    expiresAt = tokenExpiry(body, now, req.method === 'POST')
  } catch (err) {
    if (!(err instanceof RangeError)) throw err
    return res.status(400).json({ error: err.message })
  }
  if (req.method === 'PATCH') {
    const updated = await tokens.findOneAndUpdate(
      { _id: new ObjectId(id), ...filter, ...activeExpiry() },
      { $set: { expiresAt } },
      { returnDocument: 'after', projection: { digest: 0 } }
    )
    if (!updated) return res.status(404).json({ error: '令牌已失效或不存在，请重新创建。' })
    return res.json(publicToken(updated))
  }
  const name = typeof body?.name === 'string' ? body.name.trim() : ''
  if (!name || name.length > 64 || /[\x00-\x1f\x7f]/.test(name)) {
    return res.status(400).json({ error: '令牌名称应为 1 到 64 个字符。' })
  }
  await issueLimit.consume(userId)
  await inOrder('issue:' + projectId, async () => {
    if (await tokens.countDocuments({ ...filter, ...activeExpiry() }) >= 20) {
      return res.status(409).json({ error: '此项目已有 20 个令牌，请先撤销不再使用的令牌。' })
    }
    const token = 'olmcp_' + randomBytes(32).toString('base64url')
    const row = {
      _id: new ObjectId(), projectId, userId, name, digest: digest(token),
      createdAt: now, expiresAt,
    }
    await tokens.insertOne(row)
    res.status(201).json({ ...publicToken(row), token })
  })
}

export function mountEditor(router) {
  router.get(tokenPath, safeRoute(manage))
  router.post(tokenPath, safeRoute(manage))
  router.patch(tokenPath + '/:id', safeRoute(manage))
  router.delete(tokenPath + '/:id', safeRoute(manage))
}

async function authorize(req, res, next) {
  const { projectId } = getRawReqInput(req).params
  const match = /^Bearer (olmcp_[A-Za-z0-9_-]{43})$/i.exec(req.get('authorization') || '')
  const reject = () => res.set('WWW-Authenticate', 'Bearer realm="Overleaf project"')
    .status(401).json({ error: 'Invalid, expired or revoked project credential.' })
  if (!match || !validId.test(projectId)) return reject()
  const tokens = await collection()
  const filter = { projectId, digest: digest(match[1]) }
  const current = () => tokens.findOne({ ...filter, ...activeExpiry() })
  const row = await current()
  if (!row || !(await isOwner(projectId, row.userId))) return reject()
  const { userId } = row
  await rpcLimit.consume(projectId)
  res.locals.projectMcp = {
    projectId, userId, tokenId: row._id.toString(),
    authorized: async () => Boolean(await current()) && isOwner(projectId, userId),
  }
  next()
}

function checkOrigin(req, res, next) {
  // Native MCP clients normally omit Origin. Reject unsolicited browser requests.
  const origin = req.get('Origin')
  if (origin && origin !== process.env.OVERLEAF_SITE_URL?.replace(/\/$/, '')) {
    return res.sendStatus(403)
  }
  next()
}

async function sendCompiledPdf(req, res) {
  const { jobId } = getRawReqInput(req).params
  try {
    const { response, sizeBytes } = await openCompiledPdf(res.locals.projectMcp, jobId)
    res.set({
      'Content-Type': 'application/pdf',
      'Content-Length': String(sizeBytes),
      'Content-Disposition': 'attachment; filename="output.pdf"',
      'X-Content-Type-Options': 'nosniff',
    })
    await pipeline(response.body, res)
  } catch (err) {
    if (!(err instanceof ToolError)) throw err
    res.status(404).json({ error: err.message })
  }
}

export function mountTransport(app) {
  app.use('/project-mcp', express.static(fileURLToPath(new URL('./public', import.meta.url)), {
    index: false, maxAge: 0, redirect: false,
  }))
  const endpoint = '/mcp/:projectId'
  app.get(endpoint + '/builds/:jobId/output.pdf', checkOrigin, safeRoute(authorize), safeRoute(sendCompiledPdf))
  app.all(endpoint, checkOrigin, (req, res, next) => {
    if (req.method !== 'POST') return res.set('Allow', 'POST').sendStatus(405)
    if (!req.is('application/json')) return res.sendStatus(415)
    const version = req.get('MCP-Protocol-Version')
    if (version && !versions.includes(version)) return res.sendStatus(400)
    next()
  })
  app.post(endpoint, safeRoute(authorize), express.json({ limit: '12mb', inflate: false }),
    safeRoute(async (req, res) => {
      const { body } = getRawReqInput(req)
      const ctx = res.locals.projectMcp
      if (body?.method === 'tools/call' && body.params?.name === 'project_compile_pdf') {
        await compileLimit.consume(ctx.projectId)
      }
      const response = await dispatch(ctx, body)
      if (!response) return res.status(202).end()
      res.json(response)
    }),
    (err, req, res, next) => {
      const status = err.type === 'entity.too.large' ? 413 : 400
      res.status(status).json({ jsonrpc: '2.0', id: null, error: {
        code: -32700, message: status === 413 ? 'Request too large' : 'Invalid JSON',
      } })
    })
}
