/**
 * 轻匣（LiteBox）独立 Node.js 后端与静态部署服务（零第三方依赖）
 *
 * 目录架构：
 * - lib/config.mjs      统一配置文件（server/config.json）与环境变量合并加载器
 * - lib/db.mjs          Node 原生 node:sqlite 单文件数据库底座（用户/会话/验证码/提醒/发信日志）
 * - lib/mailer.mjs      统一邮件发送引擎（支持 Resend API、原生 TLS/STARTTLS SMTP、Console 调试）
 * - lib/logger.mjs      按天轮转访问日志、按 IP/功能维度聚合统计与运维查询接口
 * - lib/http.mjs        公共响应封装、安全头与并发控制
 * - lib/cache.mjs       通用 TTL + 容量上限内存缓存
 * - lib/static.mjs      Brotli/Gzip 静态托管、PWA 缓存头与 SPA 回退
 * - routes/auth.mjs       /api/auth/* 邮箱验证码注册、登录、会话、资料管理与测试发信
 * - routes/speedtest.mjs  /api/speedtest/* 局域网与自建节点网速测试
 * - routes/sporttery.mjs  /api/sporttery/results 体彩赛果大宽表数据代理与缓存
 * - routes/magnet.mjs     /api/magnet/* 磁力/种子按需流媒体、ffmpeg 兼容转码与省磁盘缓存管理
 * - routes/tts.mjs        /api/tts/* Edge 神经语音高清 MP3 与同步 SRT 字幕合成（零磁盘占用）
 * - routes/stream.mjs     /api/stream/* HLS/FLV 跨域直播流代理
 * - signaling.mjs       /ws/lan 局域网发现、WebRTC 信令与极端网络中转兜底
 */

import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import path from 'node:path'
import { Duplex } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { createAlertMonitor } from './lib/alerts.mjs'
import { sharedCache } from './lib/cache.mjs'
import { serverConfig } from './lib/config.mjs'
import { createCountdownScheduler } from './lib/countdown-scheduler.mjs'
import { closeDatabase, getDbSummary, initDatabase } from './lib/db.mjs'
import { sendJson, sendText } from './lib/http.mjs'
import { createAccessLogger } from './lib/logger.mjs'
import { getMailStatus } from './lib/mailer.mjs'
import { createStaticHandler, resolveDistDir } from './lib/static.mjs'
import { getAuthSummary, handleAuthRoutes, resolveAuthUser } from './routes/auth.mjs'
import { handleAdminRoutes } from './routes/admin.mjs'
import { handleCountdownRoutes } from './routes/countdowns.mjs'
import { handleApiTesterRoutes } from './routes/apitester.mjs'
import { handleWebdavRoutes } from './routes/webdav.mjs'
import { handleSpeedtestRoutes } from './routes/speedtest.mjs'
import { handleSportteryRoutes } from './routes/sporttery.mjs'
import {
  closeMagnetService,
  getMagnetSummary,
  handleMagnetRoutes,
} from './routes/magnet.mjs'
import { getTtsSummary, handleTtsRoutes } from './routes/tts.mjs'
import { getStreamSummary, handleStreamRoutes } from './routes/stream.mjs'
import { attachLanSignaling } from './signaling.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

const PORT = serverConfig.port
const HOST = serverConfig.host
const ENABLE_COMPRESSION = serverConfig.enableCompression

const staticHandler = createStaticHandler({
  distDir: serverConfig.distDir ? path.resolve(serverConfig.distDir) : resolveDistDir(__dirname),
  enableCompression: ENABLE_COMPRESSION,
})

// 初始化 SQLite 持久化底座（用于账号会话、验证码、平台预警与后续倒数日提醒）
if (serverConfig.auth.enabled) {
  await initDatabase(serverConfig.db.path)
}

// 启动平台安全与资源预警监控引擎（联动实时访问日志与系统资源巡检）
const alertMonitor = createAlertMonitor()

// 启动倒数日定时邮件调度器（每分钟扫描待提醒日程并幂等发送）
const countdownScheduler = createCountdownScheduler()

const accessLogger = createAccessLogger({
  enabled: serverConfig.logging.enabled,
  dir: serverConfig.logging.dir,
  retentionDays: serverConfig.logging.retentionDays,
  consoleOutput: serverConfig.logging.console,
  logStaticAssets: serverConfig.logging.logStaticAssets,
  statsToken: serverConfig.logging.statsToken,
  trustProxy: serverConfig.trustProxy,
  resolveUser: resolveAuthUser,
  onEvent: alertMonitor.onHttpEvent,
})

if (!staticHandler.hasDist) {
  console.warn(`⚠️  未找到前端构建产物：${staticHandler.indexHtml}`)
  console.warn('   静态页面访问将返回 503 提示，但 /api/* 与 /ws/lan 接口可正常供 pnpm dev 联调使用。')
}

let signalingHandle = null
let httpRedirectServer = null

const requestHandler = async (req, res) => {
  try {
    const reqProto = req.socket?.encrypted ? 'https' : 'http'
    const parsedUrl = new URL(req.url || '/', `${reqProto}://${req.headers.host || 'localhost'}`)
    const pathname = parsedUrl.pathname

    // 挂载访问日志与按 IP/功能维度聚合统计
    accessLogger.attachHttpRequest(req, res, pathname, parsedUrl)

    // 1. 健康检查接口（供 Docker / K8s / 反向代理探活）
    if (pathname === '/healthz') {
      sendJson(req, res, 200, {
        ok: true,
        service: 'litebox-server',
        https: Boolean(serverConfig.ssl.enabled),
        distReady: staticHandler.hasDist,
        compression: ENABLE_COMPRESSION ? 'br+gzip' : 'disabled',
        cache: sharedCache.getStats(),
        signaling: signalingHandle?.getStats() ?? { onlineDevices: 0, activeRooms: 0 },
        db: getDbSummary(),
        auth: getAuthSummary(),
        mail: getMailStatus(),
        magnet: getMagnetSummary(),
        tts: getTtsSummary(),
        stream: getStreamSummary(),
        logging: accessLogger.getSummary(),
        uptimeSec: Math.floor(process.uptime()),
      })
      return
    }

    // 2. 业务 API 路由分发
    if (accessLogger.handleAdminRoutes(req, res, pathname, parsedUrl)) return
    if (await handleAuthRoutes(req, res, pathname)) return
    if (await handleAdminRoutes(req, res, pathname, parsedUrl, { alertMonitor })) return
    if (await handleCountdownRoutes(req, res, pathname)) return
    if (await handleApiTesterRoutes(req, res, pathname)) return
    if (await handleWebdavRoutes(req, res, pathname)) return
    if (handleSpeedtestRoutes(req, res, pathname, parsedUrl)) return
    if (await handleSportteryRoutes(req, res, pathname, parsedUrl)) return
    if (await handleMagnetRoutes(req, res, pathname, parsedUrl)) return
    if (await handleTtsRoutes(req, res, pathname, parsedUrl)) return
    if (await handleStreamRoutes(req, res, pathname, parsedUrl)) return

    // 未知 /api/* 路径明确返回 404 JSON，避免落入 SPA 回退返回 index.html
    if (pathname.startsWith('/api/')) {
      sendJson(req, res, 404, { code: 404, message: `接口不存在: ${req.method} ${pathname}` })
      return
    }

    // 3. 前端静态资源托管与 SPA 回退
    await staticHandler.handle(req, res, pathname)
  } catch (err) {
    console.error('[LiteBox Server Error]', err)
    if (!res.headersSent) {
      sendText(req, res, 500, 'Internal Server Error')
    } else {
      res.end()
    }
  }
}

/**
 * 将已预读首包的 TCP Socket 包装为保留首包字节与客户端真实 IP 的 Duplex 流
 * （Node.js tls.TLSSocket 遇到 net.Socket 会直接接管底层 _handle 导致 JS unshift 丢失，
 *  通过 Duplex 桥接可无损把首包 TLS ClientHello 喂给 https.Server，同时完整保留 remoteAddress）
 */
function createPrefixedSocket(socket, firstChunk) {
  let pendingFirst = firstChunk
  let ended = false

  const proxy = new Duplex({
    read() {
      if (pendingFirst) {
        const chunk = pendingFirst
        pendingFirst = null
        if (!this.push(chunk)) return
      }
      socket.resume()
    },
    write(chunk, encoding, callback) {
      if (socket.destroyed) {
        callback()
        return
      }
      socket.write(chunk, encoding, callback)
    },
    final(callback) {
      if (!socket.destroyed) socket.end(callback)
      else callback()
    },
    destroy(err, callback) {
      if (!socket.destroyed) socket.destroy(err || undefined)
      callback(err)
    },
  })

  // 透传客户端真实 IP/端口及常用 Socket 控制方法，确保日志、限流与 WebSocket 行为完全一致
  Object.defineProperties(proxy, {
    remoteAddress: { get: () => socket.remoteAddress },
    remoteFamily: { get: () => socket.remoteFamily },
    remotePort: { get: () => socket.remotePort },
    localAddress: { get: () => socket.localAddress },
    localPort: { get: () => socket.localPort },
  })
  proxy.setTimeout = (...args) => {
    socket.setTimeout(...args)
    return proxy
  }
  proxy.setNoDelay = (...args) => {
    socket.setNoDelay(...args)
    return proxy
  }
  proxy.setKeepAlive = (...args) => {
    socket.setKeepAlive(...args)
    return proxy
  }
  proxy.ref = () => {
    socket.ref()
    return proxy
  }
  proxy.unref = () => {
    socket.unref()
    return proxy
  }

  socket.on('data', (chunk) => {
    if (!proxy.push(chunk)) {
      socket.pause()
    }
  })
  socket.once('end', () => {
    if (!ended) {
      ended = true
      proxy.push(null)
    }
  })
  socket.once('close', () => {
    if (!ended) {
      ended = true
      proxy.push(null)
    }
    if (!proxy.destroyed) proxy.destroy()
  })
  socket.on('error', (err) => {
    proxy.destroy(err)
  })

  return proxy
}

/** 处理同端口误发的明文 HTTP 请求，直接返回 301 跳转至同域同端口 HTTPS */
function handleSamePortHttpRedirect(socket, firstChunk) {
  let raw = firstChunk.toString('latin1')

  const tryRespond = () => {
    const headerEnd = raw.indexOf('\r\n\r\n')
    if (headerEnd === -1 && raw.length < 4096) return false

    const lines = raw.slice(0, headerEnd === -1 ? raw.length : headerEnd).split('\r\n')
    const reqLine = lines[0] || ''
    const m = /^[A-Z]+\s+(\S+)\s+HTTP\/1\.[01]$/i.exec(reqLine)
    if (!m) {
      socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n')
      return true
    }

    let reqTarget = m[1] || '/'
    if (!reqTarget.startsWith('/')) reqTarget = '/'
    reqTarget = reqTarget.replace(/[\r\n]/g, '')

    let hostHeader = ''
    for (let i = 1; i < lines.length; i++) {
      if (lines[i].toLowerCase().startsWith('host:')) {
        hostHeader = lines[i].slice(5).trim().replace(/[\r\n]/g, '')
        break
      }
    }
    if (!hostHeader) {
      hostHeader = `${HOST === '0.0.0.0' ? 'localhost' : HOST}${PORT === 443 ? '' : `:${PORT}`}`
    }

    const location = `https://${hostHeader}${reqTarget}`
    socket.end(
      `HTTP/1.1 301 Moved Permanently\r\n` +
        `Location: ${location}\r\n` +
        `Content-Type: text/plain; charset=utf-8\r\n` +
        `Content-Length: 0\r\n` +
        `Connection: close\r\n\r\n`,
    )
    return true
  }

  if (tryRespond()) return

  const onMore = (chunk) => {
    raw += chunk.toString('latin1')
    if (tryRespond()) {
      socket.off('data', onMore)
    }
  }
  socket.on('data', onMore)
  socket.setTimeout(5000, () => socket.destroy())
  socket.resume()
}

/** 按配置构建服务：未启用 SSL 时返回普通 HTTP；启用 SSL 时支持同端口自动识别 HTTP 并 301 跳转 HTTPS */
function createMainServers() {
  if (!serverConfig.ssl.enabled) {
    const httpSrv = http.createServer(requestHandler)
    return { listenServer: httpSrv, appServer: httpSrv }
  }

  const { keyPath, certPath, caPath } = serverConfig.ssl
  if (!keyPath || !certPath) {
    console.error('❌ 已启用 ssl.enabled=true，但未配置 ssl.keyPath 或 ssl.certPath！')
    console.error('   请在 server/config.json 中填写私钥 (.key) 与证书链 (.crt/.pem) 路径。')
    process.exit(1)
  }

  let tlsOptions
  try {
    tlsOptions = {
      key: fs.readFileSync(keyPath),
      cert: fs.readFileSync(certPath),
    }
    if (caPath) {
      tlsOptions.ca = fs.readFileSync(caPath)
    }
  } catch (err) {
    console.error('❌ 加载 SSL 证书文件失败，请检查文件路径与读取权限：')
    console.error(`   keyPath:  ${keyPath}`)
    console.error(`   certPath: ${certPath}`)
    if (caPath) console.error(`   caPath:   ${caPath}`)
    console.error(`   错误详情: ${err instanceof Error ? err.message : String(err)}`)
    process.exit(1)
  }

  const httpsSrv = https.createServer(tlsOptions, requestHandler)

  // 通过探测首字节识别 TLS ClientHello (0x16) 与明文 HTTP，实现单端口同时兼容 HTTPS + HTTP 自动跳转
  const tcpMuxServer = net.createServer((socket) => {
    const onPeekError = () => socket.destroy()
    socket.once('error', onPeekError)
    socket.setTimeout(10000, () => socket.destroy())

    socket.once('data', (chunk) => {
      socket.setTimeout(0)
      socket.off('error', onPeekError)
      socket.pause()

      if (chunk.length > 0 && chunk[0] === 0x16) {
        const bridged = createPrefixedSocket(socket, chunk)
        httpsSrv.emit('connection', bridged)
      } else {
        handleSamePortHttpRedirect(socket, chunk)
      }
    })
  })

  return { listenServer: tcpMuxServer, appServer: httpsSrv }
}

const { listenServer: server, appServer } = createMainServers()

signalingHandle = attachLanSignaling(appServer)
// 记录 WebSocket 局域网信令接入（快传/投屏/共享剪贴板）
appServer.on('upgrade', (req) => {
  accessLogger.logWsConnect(req)
})

server.listen(PORT, HOST, () => {
  const displayHost = HOST === '0.0.0.0' ? 'localhost' : HOST
  const isHttps = Boolean(serverConfig.ssl.enabled)
  const httpProto = isHttps ? 'https' : 'http'
  const wsProto = isHttps ? 'wss' : 'ws'
  const dbSum = getDbSummary()
  const authSum = getAuthSummary()
  const mailSum = getMailStatus()
  const magnetSum = getMagnetSummary()
  const streamSum = getStreamSummary()
  const logSum = accessLogger.getSummary()
  const mailDesc = mailSum.configured
    ? `${mailSum.provider.toUpperCase()}${mailSum.fromEmail ? ` (${mailSum.fromEmail})` : ''}`
    : `${mailSum.provider.toUpperCase()}（未完善配置）`

  // 可选：启动 HTTP -> HTTPS 301 自动跳转监听
  if (isHttps && serverConfig.ssl.httpRedirectPort > 0 && serverConfig.ssl.httpRedirectPort !== PORT) {
    const redirectPort = serverConfig.ssl.httpRedirectPort
    httpRedirectServer = http.createServer((req, res) => {
      const hostHeader = String(req.headers.host || displayHost).replace(/:\d+$/, '')
      const targetPortSuffix = PORT === 443 ? '' : `:${PORT}`
      const location = `https://${hostHeader}${targetPortSuffix}${req.url || '/'}`
      res.writeHead(301, { Location: location })
      res.end()
    })
    httpRedirectServer.listen(redirectPort, HOST)
  }

  console.log(`
  🚀 轻匣（LiteBox）独立后端与静态服务已启动
  ➜  配置文件:   ${serverConfig.configLoaded ? `已加载 ${serverConfig.configPath}` : `未检测到 config.json（可复制 config.example.json 进行配置）`}
  ➜  本地访问:   ${httpProto}://${displayHost}:${PORT}${isHttps ? '（已启用原生 HTTPS/TLS · 同端口 HTTP 自动 301 跳转 HTTPS）' : ''}${httpRedirectServer ? ` | 另监听 HTTP :${serverConfig.ssl.httpRedirectPort} 跳转` : ''}
  ➜  无线信令:   ${wsProto}://${displayHost}:${PORT}/ws/lan
  ➜  账号系统:   ${authSum.ready ? `已就绪（用户 ${dbSum.usersCount} | 注册: ${authSum.allowRegister ? '开放' : '关闭'} | 发信: ${mailDesc}）` : authSum.enabled ? `SQLite 未就绪（${dbSum.error}）` : '已禁用'}
  ➜  数据文件:   ${dbSum.ready ? dbSum.path : '未启用'}
  ➜  网速测试:   ${httpProto}://${displayHost}:${PORT}/api/speedtest/ping
  ➜  赛果接口:   ${httpProto}://${displayHost}:${PORT}/api/sporttery/results
  ➜  磁力流媒:   ${httpProto}://${displayHost}:${PORT}/api/magnet/status（${magnetSum.enabled ? (magnetSum.requiresAuth ? '口令已保护' : '未设口令') : '已禁用'} | 缓存: ${magnetSum.cacheDir}）
  ➜  语音配音:   ${httpProto}://${displayHost}:${PORT}/api/tts/status（Edge Neural TTS · 纯内存零落盘）
  ➜  直播代理:   ${httpProto}://${displayHost}:${PORT}/api/stream/status（${streamSum.enabled ? (streamSum.requiresAuth ? '口令已保护' : '未设口令') : '已禁用'} | 并发上限 ${streamSum.maxConcurrent}）
  ➜  访问日志:   ${logSum.enabled ? `${logSum.dir}（保留 ${logSum.retentionDays} 天 | 统计接口: /api/admin/logs/summary）` : '已关闭'}
  ➜  健康检查:   ${httpProto}://${displayHost}:${PORT}/healthz
  ➜  静态目录:   ${staticHandler.distDir}${staticHandler.hasDist ? '' : '（未构建，仅 API 与信令可用）'}
  ➜  内容压缩:   ${ENABLE_COMPRESSION ? '已启用 Brotli (优先) + Gzip + 内存热缓存' : '已关闭（由前置代理接管）'}
`)
  // 若管理员开启了「服务启动/重启通知」，服务就绪后异步推送提醒
  alertMonitor.notifyStartup()
})

/** 优雅关闭服务 */
const shutdown = async (signal) => {
  console.log(`\n收到 ${signal} 信号，正在优雅关闭服务...`)
  alertMonitor.close()
  countdownScheduler.close()
  sharedCache.close()
  signalingHandle?.close()
  accessLogger.close()
  closeDatabase()
  httpRedirectServer?.close()
  await closeMagnetService().catch(() => {})
  server.close(() => {
    console.log('服务已安全退出。')
    process.exit(0)
  })
  setTimeout(() => process.exit(1), 5000).unref()
}

process.on('SIGINT', () => shutdown('SIGINT'))
process.on('SIGTERM', () => shutdown('SIGTERM'))
