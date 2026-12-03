/**
 * 轻匣（LiteBox）WebDAV 代理转发路由模块（零第三方依赖）
 *
 * 解决浏览器直连 WebDAV（坚果云 / Alist / 群晖 NAS / Nextcloud 等）时的 CORS 跨域、
 * 非标方法（PROPFIND / MKCOL / MOVE）预检与凭据透传限制，同时支持大文件流式上传与下载。
 *
 * 路由（均需登录后使用，防匿名滥用）：
 * - POST /api/webdav/test      连通性与鉴权测试（PROPFIND Depth:0 / OPTIONS）
 * - POST /api/webdav/list      列出目录（PROPFIND Depth:1，返回原始 XML 供前端 DOMParser 解析）
 * - POST /api/webdav/mkdir     新建目录（MKCOL）
 * - POST /api/webdav/delete    删除文件/目录（DELETE）
 * - POST /api/webdav/move      重命名/移动（MOVE）
 * - POST /api/webdav/download  流式下载或在线预览文件（GET）
 * - POST /api/webdav/upload    流式上传文件（PUT，通过 X-WebDAV-Meta 传连接参数，Body 为原始二进制）
 *
 * 安全策略：
 * - 普通注册用户仅允许代理访问公网 WebDAV（自动 DNS 解析拦截私网/环回/云元数据 IP 防 SSRF）
 * - 站点管理员（role === 'admin'）额外允许代理局域网/本机 WebDAV 及可选跳过自签名证书校验
 */

import dns from 'node:dns/promises'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import { serverConfig } from '../lib/config.mjs'
import { sendJson } from '../lib/http.mjs'
import { resolveAuthUser } from './auth.mjs'

const MAX_JSON_BODY_BYTES = 512 * 1024 // 512 KB
const MAX_XML_RESP_BYTES = 16 * 1024 * 1024 // 16 MB（超大目录列表上限）
const MAX_UPLOAD_BYTES = 500 * 1024 * 1024 // 500 MB 流式上传上限
const REQUEST_TIMEOUT_MS = 30_000
const STREAM_TIMEOUT_MS = 10 * 60 * 1000 // 流式上传/下载最长 10 分钟
const MAX_REDIRECTS = 3

const PROPFIND_ALL_BODY =
  '<?xml version="1.0" encoding="utf-8"?>' +
  '<d:propfind xmlns:d="DAV:"><d:allprop/></d:propfind>'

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
async function validateTargetUrl(rawUrl, allowPrivate) {
  let parsed
  try {
    parsed = new URL(String(rawUrl || '').trim())
  } catch {
    throw Object.assign(new Error('请输入合法的 WebDAV 服务地址（需包含 http:// 或 https://）'), {
      statusCode: 400,
    })
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw Object.assign(new Error('仅支持 http:// 或 https:// 协议的 WebDAV 地址'), { statusCode: 400 })
  }

  const host = parsed.hostname.replace(/^\[|\]$/g, '')
  if (!allowPrivate) {
    const lower = host.toLowerCase()
    if (lower === 'localhost' || lower.endsWith('.local') || lower.endsWith('.internal')) {
      throw Object.assign(
        new Error('普通用户禁止代理访问本机或内网 WebDAV（管理员账号可直连内网 NAS）'),
        { statusCode: 403 },
      )
    }
    if (net.isIP(host)) {
      if (isPrivateIp(host)) {
        throw Object.assign(
          new Error('普通用户禁止代理访问私网/环回 IP（管理员账号可直连内网 NAS）'),
          { statusCode: 403 },
        )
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

/** 将 WebDAV 根地址与相对路径安全拼接（逐段编码中文与特殊字符） */
function joinWebdavUrl(baseUrl, remotePath = '/', trailingSlash = false) {
  const base = new URL(String(baseUrl || '').trim())
  const basePath = base.pathname.replace(/\/+$/, '')
  const cleanRel = String(remotePath || '/').replace(/^\/+/, '')
  const encodedSegments = cleanRel
    .split('/')
    .filter((s) => s.length > 0 && s !== '.')
    .map((seg) => {
      // 若已被外部编码先尝试解码再统一编码，避免双重编码
      try {
        return encodeURIComponent(decodeURIComponent(seg))
      } catch {
        return encodeURIComponent(seg)
      }
    })

  // 防止路径穿越越出 WebDAV 根目录
  if (encodedSegments.includes('..')) {
    throw Object.assign(new Error('非法路径：不允许包含 .. 上级目录穿越'), { statusCode: 400 })
  }

  let joined = `${basePath}/${encodedSegments.join('/')}`
  if (!joined.startsWith('/')) joined = `/${joined}`
  joined = joined.replace(/\/{2,}/g, '/')
  if (trailingSlash && !joined.endsWith('/')) {
    joined += '/'
  }
  base.pathname = joined
  base.search = ''
  base.hash = ''
  return base.toString()
}

/** 构造 Basic 认证头（空凭据时跳过） */
function buildAuthHeader(username, password) {
  const u = String(username ?? '')
  const p = String(password ?? '')
  if (!u && !p) return null
  return `Basic ${Buffer.from(`${u}:${p}`, 'utf8').toString('base64')}`
}

/** 读取 JSON 请求体 */
function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let total = 0
    req.on('data', (chunk) => {
      total += chunk.length
      if (total > MAX_JSON_BODY_BYTES) {
        reject(Object.assign(new Error('请求体过大'), { statusCode: 413 }))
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
        reject(Object.assign(new Error('请求体不是合法的 JSON'), { statusCode: 400 }))
      }
    })
    req.on('error', () => reject(Object.assign(new Error('读取请求体失败'), { statusCode: 400 })))
  })
}

/** 读取响应体为 Buffer（带体积上限） */
function readStreamBuffer(stream, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let total = 0
    stream.on('data', (chunk) => {
      total += chunk.length
      if (total > maxBytes) {
        reject(Object.assign(new Error('WebDAV 响应内容超出体积上限'), { statusCode: 502 }))
        stream.destroy()
        return
      }
      chunks.push(chunk)
    })
    stream.on('end', () => resolve(Buffer.concat(chunks)))
    stream.on('error', (err) => reject(err))
  })
}

/**
 * 发起 WebDAV 上游请求（支持重定向安全校验、Basic 鉴权与可选跳过自签名证书）
 * 返回原始 http.IncomingMessage 供调用方读取正文或流式 pipe
 */
async function sendWebdavRequest({
  url,
  method,
  headers = {},
  body = null,
  allowPrivate = false,
  insecureTls = false,
  timeoutMs = REQUEST_TIMEOUT_MS,
  redirectCount = 0,
}) {
  const parsed = await validateTargetUrl(url, allowPrivate)
  const mod = parsed.protocol === 'https:' ? https : http

  const reqHeaders = {
    'User-Agent': 'LiteBox-WebDAV-Client/1.0',
    ...headers,
  }
  if (typeof body === 'string' || Buffer.isBuffer(body)) {
    reqHeaders['Content-Length'] = Buffer.byteLength(body)
  }

  const upstreamRes = await new Promise((resolve, reject) => {
    const upstreamReq = mod.request(
      parsed,
      {
        method,
        headers: reqHeaders,
        timeout: timeoutMs,
        ...(parsed.protocol === 'https:' && insecureTls ? { rejectUnauthorized: false } : {}),
      },
      (res) => resolve(res),
    )

    upstreamReq.on('timeout', () => {
      upstreamReq.destroy(Object.assign(new Error('连接 WebDAV 服务超时'), { statusCode: 504 }))
    })
    upstreamReq.on('error', (err) => {
      reject(
        Object.assign(new Error(`连接 WebDAV 服务失败：${err.message}`), {
          statusCode: 502,
        }),
      )
    })

    if (typeof body === 'string' || Buffer.isBuffer(body)) {
      upstreamReq.end(body)
    } else {
      upstreamReq.end()
    }
  })

  // 处理 301/302/307/308 重定向（例如目录末尾缺斜杠）
  const status = upstreamRes.statusCode || 0
  const location = upstreamRes.headers.location
  if ([301, 302, 307, 308].includes(status) && location && redirectCount < MAX_REDIRECTS) {
    upstreamRes.resume()
    const nextUrl = new URL(location, parsed).toString()
    return sendWebdavRequest({
      url: nextUrl,
      method,
      headers,
      body,
      allowPrivate,
      insecureTls,
      timeoutMs,
      redirectCount: redirectCount + 1,
    })
  }

  return { res: upstreamRes, finalUrl: parsed.toString() }
}

/** 统一鉴权守卫 */
function requireAuthUser(req, res) {
  if (!serverConfig.auth.enabled) {
    return { id: 0, email: 'local', role: 'admin' }
  }
  const user = resolveAuthUser(req)
  if (!user) {
    sendJson(req, res, 401, {
      ok: false,
      code: 'AUTH_REQUIRED',
      message: '请先登录账号后再使用后端代理连接 WebDAV（或切换至「浏览器直连」模式）',
    })
    return null
  }
  return user
}

/** 友好化 WebDAV HTTP 状态码错误信息 */
function formatDavError(status, statusText) {
  if (status === 401) return '认证失败（401）：请检查用户名、密码或应用专用密码是否正确'
  if (status === 403) return '拒绝访问（403）：账号可能没有该目录的读写权限'
  if (status === 404) return '路径不存在（404）：请确认 WebDAV 地址与目录路径是否正确'
  if (status === 405) return '服务端不支持该操作（405）：当前地址可能不是标准 WebDAV 入口'
  if (status === 409) return '操作冲突（409）：父目录可能不存在或目标名称冲突'
  if (status === 412) return '目标已存在（412）：已阻止覆盖同名文件/目录'
  if (status === 423) return '资源已锁定（423）：目标文件正被其他客户端占用'
  if (status === 507) return '存储空间不足（507）：WebDAV 空间已满'
  return `WebDAV 返回 HTTP ${status} ${statusText || ''}`.trim()
}

/** 路由主入口 */
export async function handleWebdavRoutes(req, res, pathname) {
  if (!pathname.startsWith('/api/webdav/')) return false

  if (req.method !== 'POST') {
    sendJson(req, res, 405, { ok: false, message: '请使用 POST 请求访问 WebDAV 代理接口' })
    return true
  }

  const user = requireAuthUser(req, res)
  if (!user) return true

  const allowPrivate = user.role === 'admin'

  try {
    // 1. 流式上传（请求体为原始文件二进制，连接信息在 X-WebDAV-Meta 请求头中）
    if (pathname === '/api/webdav/upload') {
      const rawMetaHeader = req.headers['x-webdav-meta']
      if (typeof rawMetaHeader !== 'string' || !rawMetaHeader.trim()) {
        sendJson(req, res, 400, { ok: false, message: '缺少 X-WebDAV-Meta 上传元信息头' })
        return true
      }

      let meta
      try {
        meta = JSON.parse(Buffer.from(rawMetaHeader, 'base64').toString('utf8'))
      } catch {
        sendJson(req, res, 400, { ok: false, message: 'X-WebDAV-Meta 解析失败' })
        return true
      }

      const contentLength = Number(req.headers['content-length'] || 0)
      if (contentLength > MAX_UPLOAD_BYTES) {
        sendJson(req, res, 413, {
          ok: false,
          message: `单次代理上传上限为 ${Math.round(MAX_UPLOAD_BYTES / 1024 / 1024)} MB`,
        })
        return true
      }

      const targetUrl = joinWebdavUrl(meta.baseUrl, meta.path, false)
      const parsed = await validateTargetUrl(targetUrl, allowPrivate)
      const insecureTls = allowPrivate && Boolean(meta.insecureTls)
      const authHeader = buildAuthHeader(meta.username, meta.password)

      const headers = {
        'User-Agent': 'LiteBox-WebDAV-Client/1.0',
        'Content-Type': meta.contentType || req.headers['content-type'] || 'application/octet-stream',
      }
      if (authHeader) headers.Authorization = authHeader
      if (req.headers['content-length']) {
        headers['Content-Length'] = req.headers['content-length']
      }

      const mod = parsed.protocol === 'https:' ? https : http

      const upstreamResult = await new Promise((resolve, reject) => {
        let received = 0
        const upstreamReq = mod.request(
          parsed,
          {
            method: 'PUT',
            headers,
            timeout: STREAM_TIMEOUT_MS,
            ...(parsed.protocol === 'https:' && insecureTls ? { rejectUnauthorized: false } : {}),
          },
          async (upstreamRes) => {
            try {
              upstreamRes.resume()
              resolve({
                status: upstreamRes.statusCode || 0,
                statusText: upstreamRes.statusMessage || '',
              })
            } catch (err) {
              reject(err)
            }
          },
        )

        upstreamReq.on('timeout', () => {
          upstreamReq.destroy(Object.assign(new Error('上传超时'), { statusCode: 504 }))
        })
        upstreamReq.on('error', (err) => {
          reject(Object.assign(new Error(`上传至 WebDAV 失败：${err.message}`), { statusCode: 502 }))
        })

        req.on('data', (chunk) => {
          received += chunk.length
          if (received > MAX_UPLOAD_BYTES) {
            upstreamReq.destroy(Object.assign(new Error('上传文件超出大小上限'), { statusCode: 413 }))
            req.destroy()
          }
        })
        req.on('aborted', () => {
          upstreamReq.destroy()
        })
        req.pipe(upstreamReq)
      })

      if (upstreamResult.status >= 200 && upstreamResult.status < 300) {
        sendJson(req, res, 200, { ok: true, status: upstreamResult.status })
      } else {
        sendJson(req, res, 200, {
          ok: false,
          status: upstreamResult.status,
          message: formatDavError(upstreamResult.status, upstreamResult.statusText),
        })
      }
      return true
    }

    // 其余接口均为 JSON 请求体
    const payload = await readJsonBody(req)
    const { baseUrl, username = '', password = '', insecureTls: reqInsecure = false } = payload
    const insecureTls = allowPrivate && Boolean(reqInsecure)
    const authHeader = buildAuthHeader(username, password)
    const baseHeaders = authHeader ? { Authorization: authHeader } : {}

    // 2. 测试连接
    if (pathname === '/api/webdav/test') {
      const started = Date.now()
      const targetUrl = joinWebdavUrl(baseUrl, '/', true)
      const { res: upRes } = await sendWebdavRequest({
        url: targetUrl,
        method: 'PROPFIND',
        headers: {
          ...baseHeaders,
          Depth: '0',
          'Content-Type': 'application/xml; charset=utf-8',
        },
        body: PROPFIND_ALL_BODY,
        allowPrivate,
        insecureTls,
      })
      upRes.resume()
      const elapsedMs = Date.now() - started
      const status = upRes.statusCode || 0
      const ok = status === 207 || (status >= 200 && status < 300)

      sendJson(req, res, 200, {
        ok,
        status,
        statusText: upRes.statusMessage || '',
        elapsedMs,
        dav: upRes.headers.dav || null,
        allow: upRes.headers.allow || null,
        message: ok ? '连接成功' : formatDavError(status, upRes.statusMessage),
      })
      return true
    }

    // 3. 列出目录（PROPFIND Depth: 1）
    if (pathname === '/api/webdav/list') {
      const remotePath = payload.path || '/'
      const targetUrl = joinWebdavUrl(baseUrl, remotePath, true)
      const { res: upRes, finalUrl } = await sendWebdavRequest({
        url: targetUrl,
        method: 'PROPFIND',
        headers: {
          ...baseHeaders,
          Depth: '1',
          'Content-Type': 'application/xml; charset=utf-8',
        },
        body: PROPFIND_ALL_BODY,
        allowPrivate,
        insecureTls,
      })

      const status = upRes.statusCode || 0
      if (status !== 207 && !(status >= 200 && status < 300)) {
        upRes.resume()
        sendJson(req, res, 200, {
          ok: false,
          status,
          message: formatDavError(status, upRes.statusMessage),
        })
        return true
      }

      const xmlBuf = await readStreamBuffer(upRes, MAX_XML_RESP_BYTES)
      sendJson(req, res, 200, {
        ok: true,
        status,
        finalUrl,
        xml: xmlBuf.toString('utf8'),
      })
      return true
    }

    // 4. 新建目录（MKCOL）
    if (pathname === '/api/webdav/mkdir') {
      const targetUrl = joinWebdavUrl(baseUrl, payload.path, true)
      const { res: upRes } = await sendWebdavRequest({
        url: targetUrl,
        method: 'MKCOL',
        headers: baseHeaders,
        allowPrivate,
        insecureTls,
      })
      upRes.resume()
      const status = upRes.statusCode || 0
      const ok = status >= 200 && status < 300
      sendJson(req, res, 200, {
        ok,
        status,
        message: ok ? '文件夹已创建' : formatDavError(status, upRes.statusMessage),
      })
      return true
    }

    // 5. 删除文件或目录（DELETE）
    if (pathname === '/api/webdav/delete') {
      const targetUrl = joinWebdavUrl(baseUrl, payload.path, Boolean(payload.isDirectory))
      const { res: upRes } = await sendWebdavRequest({
        url: targetUrl,
        method: 'DELETE',
        headers: baseHeaders,
        allowPrivate,
        insecureTls,
      })
      upRes.resume()
      const status = upRes.statusCode || 0
      const ok = status >= 200 && status < 300
      sendJson(req, res, 200, {
        ok,
        status,
        message: ok ? '已删除' : formatDavError(status, upRes.statusMessage),
      })
      return true
    }

    // 6. 重命名 / 移动（MOVE）
    if (pathname === '/api/webdav/move') {
      const srcUrl = joinWebdavUrl(baseUrl, payload.fromPath, Boolean(payload.isDirectory))
      const destUrl = joinWebdavUrl(baseUrl, payload.toPath, Boolean(payload.isDirectory))
      // 再次确保目标地址也在安全边界内
      await validateTargetUrl(destUrl, allowPrivate)

      const { res: upRes } = await sendWebdavRequest({
        url: srcUrl,
        method: 'MOVE',
        headers: {
          ...baseHeaders,
          Destination: destUrl,
          Overwrite: payload.overwrite ? 'T' : 'F',
        },
        allowPrivate,
        insecureTls,
      })
      upRes.resume()
      const status = upRes.statusCode || 0
      const ok = status >= 200 && status < 300
      sendJson(req, res, 200, {
        ok,
        status,
        message: ok ? '重命名成功' : formatDavError(status, upRes.statusMessage),
      })
      return true
    }

    // 7. 流式下载或预览文件（GET）
    if (pathname === '/api/webdav/download') {
      const targetUrl = joinWebdavUrl(baseUrl, payload.path, false)
      const { res: upRes } = await sendWebdavRequest({
        url: targetUrl,
        method: 'GET',
        headers: baseHeaders,
        allowPrivate,
        insecureTls,
        timeoutMs: STREAM_TIMEOUT_MS,
      })

      const status = upRes.statusCode || 0
      if (status < 200 || status >= 300) {
        upRes.resume()
        sendJson(req, res, status >= 400 ? status : 502, {
          ok: false,
          status,
          message: formatDavError(status, upRes.statusMessage),
        })
        return true
      }

      const contentType = upRes.headers['content-type'] || 'application/octet-stream'
      const outHeaders = {
        'Content-Type': contentType,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      }
      if (upRes.headers['content-length']) {
        outHeaders['Content-Length'] = upRes.headers['content-length']
      }
      res.writeHead(200, outHeaders)
      upRes.pipe(res)
      req.on('close', () => {
        if (!res.writableEnded) upRes.destroy()
      })
      return true
    }

    sendJson(req, res, 404, { ok: false, message: `未知 WebDAV 接口：${pathname}` })
    return true
  } catch (err) {
    const statusCode = Number(err?.statusCode) || 500
    if (!res.headersSent) {
      sendJson(req, res, statusCode, {
        ok: false,
        message: err instanceof Error ? err.message : 'WebDAV 代理请求异常',
      })
    } else {
      res.end()
    }
    return true
  }
}
