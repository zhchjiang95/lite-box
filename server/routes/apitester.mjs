/**
 * 轻匣（LiteBox）开发者 API 代理与 WS/WSS 连通性深度探测路由模块（零第三方依赖）
 *
 * 路由（均需登录后使用，防匿名滥用）：
 * - POST /api/dev/proxy     HTTP/HTTPS 跨域代理转发（返回真实状态码、完整响应头、耗时与正文）
 * - POST /api/dev/ws-probe  原生 TCP/TLS + RFC 6455 WebSocket 握手探测（返回 101 响应头、耗时与 WSS 证书有效期诊断）
 *
 * 安全策略：
 * - 普通注册用户仅允许探测公网地址（自动执行 DNS 解析并拦截环回/私网/云元数据 IP 防 SSRF）
 * - 站点管理员（role === 'admin'）额外允许探测本机与局域网地址，便于排查自建服务
 */

import crypto from 'node:crypto'
import dns from 'node:dns/promises'
import net from 'node:net'
import tls from 'node:tls'
import { serverConfig } from '../lib/config.mjs'
import { getDb } from '../lib/db.mjs'
import { sendJson } from '../lib/http.mjs'
import { resolveAuthUser } from './auth.mjs'

const MAX_REQ_BODY_BYTES = 1024 * 1024 // 1 MB
const MAX_RESP_BODY_BYTES = 2 * 1024 * 1024 // 2 MB
const VALID_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'])
const BLOCKED_REQ_HEADERS = new Set(['host', 'connection', 'content-length', 'transfer-encoding'])

async function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let total = 0
    req.on('data', (chunk) => {
      total += chunk.length
      if (total > MAX_REQ_BODY_BYTES) {
        reject(new Error('请求体过大（上限 1 MB）'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({})
        return
      }
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        resolve(parsed && typeof parsed === 'object' ? parsed : {})
      } catch {
        reject(new Error('请求体不是合法的 JSON 格式'))
      }
    })
    req.on('error', () => reject(new Error('读取请求体失败')))
  })
}

function isPrivateIPv4(ip) {
  const parts = ip.split('.').map(Number)
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true
  const [a, b] = parts
  if (a === 0 || a === 10 || a === 127) return true
  if (a === 169 && b === 254) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  if (a === 100 && b >= 64 && b <= 127) return true
  if (a >= 224) return true
  return false
}

function isPrivateIPv6(ip) {
  const lower = ip.toLowerCase()
  if (lower === '::1' || lower === '::') return true
  if (lower.startsWith('::ffff:')) return isPrivateIPv4(lower.slice(7))
  if (lower.startsWith('fc') || lower.startsWith('fd')) return true
  if (/^fe[89ab]/.test(lower)) return true
  return false
}

function isPrivateIp(ip) {
  const ver = net.isIP(ip)
  if (ver === 4) return isPrivateIPv4(ip)
  if (ver === 6) return isPrivateIPv6(ip)
  return true
}

/** 校验目标 URL 合法性与 SSRF 防护 */
async function validateTargetUrl(rawUrl, allowedProtocols, allowPrivate) {
  let parsed
  try {
    parsed = new URL(String(rawUrl || '').trim())
  } catch {
    throw Object.assign(new Error('请输入合法的完整地址（含协议头）'), { statusCode: 400 })
  }

  if (!allowedProtocols.includes(parsed.protocol)) {
    throw Object.assign(new Error(`仅支持 ${allowedProtocols.join(' / ')} 协议`), { statusCode: 400 })
  }

  const host = parsed.hostname.replace(/^\[|\]$/g, '')
  if (!allowPrivate) {
    const lower = host.toLowerCase()
    if (lower === 'localhost' || lower.endsWith('.local') || lower.endsWith('.internal')) {
      throw Object.assign(new Error('普通用户禁止代理访问本机或内网地址（管理员账号可测内网）'), {
        statusCode: 403,
      })
    }
    if (net.isIP(host)) {
      if (isPrivateIp(host)) {
        throw Object.assign(new Error('普通用户禁止代理访问私网/环回 IP（管理员账号可测内网）'), {
          statusCode: 403,
        })
      }
    } else {
      let records
      try {
        records = await dns.lookup(host, { all: true })
      } catch {
        throw Object.assign(new Error(`DNS 无法解析域名：${host}`), { statusCode: 502 })
      }
      if (!records || records.length === 0 || records.some((r) => isPrivateIp(r.address))) {
        throw Object.assign(new Error('目标域名解析指向私网地址，已被安全策略拦截'), {
          statusCode: 403,
        })
      }
    }
  }

  return parsed
}

/** 鉴权：要求已登录账号 */
function requireLoggedIn(req, res) {
  if (!serverConfig.auth.enabled || !getDb()) {
    sendJson(req, res, 503, { code: 503, message: '服务端账号系统未启用，请改用浏览器直连模式' })
    return null
  }
  const user = resolveAuthUser(req)
  if (!user) {
    sendJson(req, res, 401, { code: 401, message: '使用后端代理与 WSS 深度探测需先登录账号' })
    return null
  }
  return user
}

/** 执行原生 TCP/TLS + WebSocket RFC 6455 握手探测 */
async function probeWebSocketHandshake({
  targetUrl,
  protocols = [],
  headers = {},
  timeoutMs = 10000,
  rejectUnauthorized = true,
}) {
  const isWss = targetUrl.protocol === 'wss:'
  const host = targetUrl.hostname.replace(/^\[|\]$/g, '')
  const port = Number(targetUrl.port) || (isWss ? 443 : 80)
  const reqPath = `${targetUrl.pathname || '/'}${targetUrl.search || ''}`
  const hostHeader = targetUrl.port ? `${host}:${port}` : host

  const wsKey = crypto.randomBytes(16).toString('base64')
  const expectedAccept = crypto
    .createHash('sha1')
    .update(`${wsKey}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
    .digest('base64')

  const startedAt = performance.now()
  let connectMs = 0

  return new Promise((resolve) => {
    let settled = false
    let socket = null
    let rawResp = ''
    let tlsInfo = null

    const finish = (payload) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try {
        socket?.destroy()
      } catch {
        // 忽略关闭异常
      }
      resolve(payload)
    }

    const timer = setTimeout(() => {
      finish({
        connected: false,
        stage: connectMs ? 'handshake' : 'connect',
        durationMs: Math.round(performance.now() - startedAt),
        error: `连接或握手超时（>${timeoutMs}ms）`,
        tls: tlsInfo,
      })
    }, timeoutMs)

    const onConnected = () => {
      connectMs = Math.round(performance.now() - startedAt)
      if (isWss && socket && typeof socket.getPeerCertificate === 'function') {
        try {
          const cert = socket.getPeerCertificate(false)
          const validToMs = cert?.valid_to ? Date.parse(cert.valid_to) : NaN
          const daysRemaining = Number.isFinite(validToMs)
            ? Math.floor((validToMs - Date.now()) / 86400_000)
            : null
          tlsInfo = {
            authorized: Boolean(socket.authorized),
            authorizationError: socket.authorizationError ? String(socket.authorizationError) : '',
            protocol: typeof socket.getProtocol === 'function' ? socket.getProtocol() || '' : '',
            subjectCN: cert?.subject?.CN || '',
            issuer: cert?.issuer?.O || cert?.issuer?.CN || '',
            validFrom: cert?.valid_from || '',
            validTo: cert?.valid_to || '',
            daysRemaining,
          }
        } catch {
          tlsInfo = null
        }
      }

      const headerLines = [
        `GET ${reqPath} HTTP/1.1`,
        `Host: ${hostHeader}`,
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Key: ${wsKey}`,
        'Sec-WebSocket-Version: 13',
        `Origin: ${isWss ? 'https' : 'http'}://${hostHeader}`,
      ]
      if (protocols.length > 0) {
        headerLines.push(`Sec-WebSocket-Protocol: ${protocols.join(', ')}`)
      }
      for (const [k, v] of Object.entries(headers || {})) {
        const key = String(k || '').trim()
        const lower = key.toLowerCase()
        if (!key || BLOCKED_REQ_HEADERS.has(lower) || lower.startsWith('sec-websocket-') || lower === 'upgrade') {
          continue
        }
        headerLines.push(`${key}: ${String(v ?? '').replace(/[\r\n]/g, '')}`)
      }
      socket.write(`${headerLines.join('\r\n')}\r\n\r\n`)
    }

    try {
      socket = isWss
        ? tls.connect(
            {
              host,
              port,
              servername: net.isIP(host) ? undefined : host,
              rejectUnauthorized,
            },
            onConnected,
          )
        : net.connect({ host, port }, onConnected)
    } catch (err) {
      finish({
        connected: false,
        stage: 'connect',
        durationMs: Math.round(performance.now() - startedAt),
        error: err instanceof Error ? err.message : String(err),
        tls: null,
      })
      return
    }

    socket.on('data', (chunk) => {
      rawResp += chunk.toString('latin1')
      const endIdx = rawResp.indexOf('\r\n\r\n')
      if (endIdx === -1 && rawResp.length < 16384) return

      const headerBlock = rawResp.slice(0, endIdx === -1 ? rawResp.length : endIdx)
      const lines = headerBlock.split('\r\n')
      const statusLine = lines[0] || ''
      const m = /^HTTP\/1\.[01]\s+(\d{3})\s*(.*)$/i.exec(statusLine)
      const statusCode = m ? Number(m[1]) : 0
      const statusText = m ? m[2].trim() : statusLine

      const respHeaders = []
      let acceptHeader = ''
      let negotiatedProtocol = ''
      for (let i = 1; i < lines.length; i++) {
        const sep = lines[i].indexOf(':')
        if (sep === -1) continue
        const k = lines[i].slice(0, sep).trim()
        const v = lines[i].slice(sep + 1).trim()
        respHeaders.push([k, v])
        if (k.toLowerCase() === 'sec-websocket-accept') acceptHeader = v
        if (k.toLowerCase() === 'sec-websocket-protocol') negotiatedProtocol = v
      }

      const acceptValid = statusCode === 101 && acceptHeader === expectedAccept
      finish({
        connected: statusCode === 101,
        acceptValid,
        statusCode,
        statusText,
        connectMs,
        durationMs: Math.round(performance.now() - startedAt),
        negotiatedProtocol,
        headers: respHeaders,
        tls: tlsInfo,
        error:
          statusCode === 101
            ? acceptValid
              ? ''
              : '收到 101 但 Sec-WebSocket-Accept 校验不匹配'
            : `服务端拒绝升级 WebSocket（HTTP ${statusCode} ${statusText}）`,
      })
    })

    socket.on('error', (err) => {
      finish({
        connected: false,
        stage: connectMs ? 'handshake' : 'connect',
        connectMs,
        durationMs: Math.round(performance.now() - startedAt),
        error: err instanceof Error ? err.message : String(err),
        errorCode: err?.code || '',
        tls: tlsInfo,
      })
    })

    socket.on('close', () => {
      finish({
        connected: false,
        stage: 'handshake',
        connectMs,
        durationMs: Math.round(performance.now() - startedAt),
        error: '服务端未返回有效 WebSocket 握手响应即关闭连接',
        tls: tlsInfo,
      })
    })
  })
}

/** 处理 /api/dev/* 开发者接口测试路由 */
export async function handleApiTesterRoutes(req, res, pathname) {
  if (pathname !== '/api/dev/proxy' && pathname !== '/api/dev/ws-probe') return false
  if (req.method !== 'POST') return false

  const user = requireLoggedIn(req, res)
  if (!user) return true

  let body
  try {
    body = await readJsonBody(req)
  } catch (err) {
    sendJson(req, res, 400, { code: 400, message: err.message })
    return true
  }

  const allowPrivate = user.role === 'admin'

  // 1. HTTP / HTTPS 跨域代理测试
  if (pathname === '/api/dev/proxy') {
    const method = String(body.method || 'GET').trim().toUpperCase()
    if (!VALID_METHODS.has(method)) {
      sendJson(req, res, 400, { code: 400, message: `不支持的 HTTP 方法：${method}` })
      return true
    }

    let targetUrl
    try {
      targetUrl = await validateTargetUrl(body.url, ['http:', 'https:'], allowPrivate)
    } catch (err) {
      sendJson(req, res, err.statusCode || 400, { code: err.statusCode || 400, message: err.message })
      return true
    }

    const timeoutMs = Math.max(1000, Math.min(30000, Number(body.timeoutMs) || 15000))
    const followRedirects = body.followRedirects !== false
    const reqHeaders = new Headers()
    if (body.headers && typeof body.headers === 'object') {
      for (const [k, v] of Object.entries(body.headers)) {
        const key = String(k || '').trim()
        if (!key || BLOCKED_REQ_HEADERS.has(key.toLowerCase())) continue
        reqHeaders.set(key, String(v ?? ''))
      }
    }
    if (!reqHeaders.has('user-agent')) {
      reqHeaders.set('user-agent', 'LiteBox-API-Tester/1.0')
    }

    const init = {
      method,
      headers: reqHeaders,
      redirect: followRedirects ? 'follow' : 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    }
    if (method !== 'GET' && method !== 'HEAD' && body.body !== undefined && body.body !== null && body.body !== '') {
      init.body = typeof body.body === 'string' ? body.body : JSON.stringify(body.body)
    }

    const startHr = performance.now()
    try {
      const resp = await fetch(targetUrl, init)
      const arrayBuf = await resp.arrayBuffer()
      const durationMs = Math.round(performance.now() - startHr)

      if (arrayBuf.byteLength > MAX_RESP_BODY_BYTES) {
        sendJson(req, res, 413, {
          code: 413,
          message: `响应体过大（${(arrayBuf.byteLength / 1024 / 1024).toFixed(2)} MB，代理上限 2 MB）`,
        })
        return true
      }

      const buf = Buffer.from(arrayBuf)
      const contentType = resp.headers.get('content-type') || ''
      const isTextLike =
        /^(text\/|application\/(json|xml|javascript|x-www-form-urlencoded|xhtml)|.*\+(json|xml))/i.test(
          contentType,
        ) || contentType === ''

      const respHeaders = []
      resp.headers.forEach((v, k) => respHeaders.push([k, v]))

      sendJson(req, res, 200, {
        ok: true,
        status: resp.status,
        statusText: resp.statusText,
        durationMs,
        sizeBytes: buf.byteLength,
        contentType,
        headers: respHeaders,
        redirected: resp.redirected,
        finalUrl: resp.url,
        isBase64: !isTextLike,
        body: isTextLike ? buf.toString('utf8') : buf.toString('base64'),
      })
    } catch (err) {
      const durationMs = Math.round(performance.now() - startHr)
      const cause = err?.cause?.code || err?.cause?.message || ''
      const detail = err instanceof Error ? err.message : String(err)
      sendJson(req, res, 502, {
        code: 502,
        durationMs,
        message: `代理请求失败：${detail}${cause ? ` (${cause})` : ''}`,
      })
    }
    return true
  }

  // 2. WS / WSS 服务端握手与 TLS 证书深度探测
  if (pathname === '/api/dev/ws-probe') {
    let targetUrl
    try {
      targetUrl = await validateTargetUrl(body.url, ['ws:', 'wss:'], allowPrivate)
    } catch (err) {
      sendJson(req, res, err.statusCode || 400, { code: err.statusCode || 400, message: err.message })
      return true
    }

    const protocols = Array.isArray(body.protocols)
      ? body.protocols.map((s) => String(s || '').trim()).filter(Boolean).slice(0, 8)
      : []
    const timeoutMs = Math.max(1000, Math.min(20000, Number(body.timeoutMs) || 10000))
    const rejectUnauthorized = body.rejectUnauthorized !== false

    const result = await probeWebSocketHandshake({
      targetUrl,
      protocols,
      headers: body.headers && typeof body.headers === 'object' ? body.headers : {},
      timeoutMs,
      rejectUnauthorized,
    })

    sendJson(req, res, 200, {
      ok: true,
      url: targetUrl.toString(),
      protocol: targetUrl.protocol.replace(':', '').toUpperCase(),
      ...result,
    })
    return true
  }

  return false
}
