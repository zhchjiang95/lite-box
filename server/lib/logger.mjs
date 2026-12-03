/**
 * 轻匣（LiteBox）轻量访问日志与按 IP / 功能维度统计模块（零第三方依赖）
 *
 * 核心能力：
 * - 按天轮转落盘：
 *   1) access-YYYY-MM-DD.jsonl  每条有效请求的明细（时间、真实IP、方法、脱敏路径、归类功能、状态码、耗时、UA摘要）
 *   2) stats-YYYY-MM-DD.json    按 IP 与功能聚合的使用次数、首次/末次访问时间与错误/鉴权失败计数（重启自动续接）
 * - 默认过滤 .js/.css/.png/.woff2 等静态碎片噪音，聚焦业务 API、页面工具、WebSocket 频道与异常/越权请求
 * - 自动脱敏 query 中的 token 参数，防止明文口令落盘
 * - 启动与跨天自动清理超过 retentionDays 的过期日志，严控磁盘空间
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { sendJson } from './http.mjs'

const STATIC_NOISE_EXTS = new Set([
  '.js',
  '.mjs',
  '.css',
  '.map',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.avif',
  '.gif',
  '.svg',
  '.ico',
  '.woff',
  '.woff2',
  '.ttf',
  '.wasm',
  '.webmanifest',
])

const pad2 = (n) => String(n).padStart(2, '0')

/** 格式化本地日期 YYYY-MM-DD */
export function formatLocalDate(d = new Date()) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

/** 格式化本地时间 YYYY-MM-DD HH:mm:ss */
export function formatLocalDateTime(d = new Date()) {
  return `${formatLocalDate(d)} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`
}

/**
 * 提取客户端真实 IP
 * trustProxy=false（默认，直接端口转发）时强制取 TCP 底层远端地址，杜绝伪造 X-Forwarded-For 绕过限次；
 * trustProxy=true（前置 Nginx/Caddy 反代）时才读取 X-Forwarded-For / X-Real-IP。
 */
export function extractClientIp(req, trustProxy = false) {
  let raw = ''
  if (trustProxy) {
    const xff = req.headers['x-forwarded-for']
    if (typeof xff === 'string' && xff.trim()) {
      raw = xff.split(',')[0].trim()
    } else if (typeof req.headers['x-real-ip'] === 'string' && req.headers['x-real-ip'].trim()) {
      raw = req.headers['x-real-ip'].trim()
    }
  }
  if (!raw) {
    raw = req.socket?.remoteAddress || 'unknown'
  }
  if (raw.startsWith('::ffff:')) return raw.slice(7)
  if (raw === '::1') return '127.0.0.1'
  return raw || 'unknown'
}

/** 判断是否本机环回 IP */
export function isLoopbackIp(ip) {
  return ip === '127.0.0.1' || ip === '::1' || ip === 'localhost'
}

/** 脱敏路径与查询串中的敏感参数（如 token） */
export function sanitizeRequestTarget(rawUrl) {
  try {
    const u = new URL(rawUrl || '/', 'http://localhost')
    for (const key of ['token', 'key', 'password', 'secret']) {
      if (u.searchParams.has(key)) {
        u.searchParams.set(key, '***')
      }
    }
    const q = u.searchParams.toString()
    return q ? `${u.pathname}?${q}` : u.pathname
  } catch {
    return String(rawUrl || '/').slice(0, 200)
  }
}

/** 将请求归类为易读的中文功能名与标准化接口 Key */
export function classifyFeature(method, pathname, parsedUrl) {
  // 0. 账号认证与邮件发信
  if (pathname.startsWith('/api/auth/')) {
    if (pathname === '/api/auth/send-code') return { feature: '账号认证 · 发送验证码', endpoint: 'POST /api/auth/send-code', isPollNoise: false }
    if (pathname === '/api/auth/register') return { feature: '账号认证 · 邮箱注册', endpoint: 'POST /api/auth/register', isPollNoise: false }
    if (pathname === '/api/auth/login') return { feature: '账号认证 · 账号登录', endpoint: 'POST /api/auth/login', isPollNoise: false }
    if (pathname === '/api/auth/reset-password') return { feature: '账号认证 · 重置密码', endpoint: 'POST /api/auth/reset-password', isPollNoise: false }
    if (pathname === '/api/auth/logout') return { feature: '账号认证 · 退出登录', endpoint: 'POST /api/auth/logout', isPollNoise: false }
    if (pathname === '/api/auth/profile') return { feature: '账号认证 · 资料更新', endpoint: 'PATCH /api/auth/profile', isPollNoise: false }
    if (pathname === '/api/auth/test-email') return { feature: '账号认证 · 测试发信', endpoint: 'POST /api/auth/test-email', isPollNoise: false }
    if (pathname === '/api/auth/status' || pathname === '/api/auth/me') {
      return { feature: '账号认证 · 会话检测', endpoint: `GET ${pathname}`, isPollNoise: true }
    }
    return { feature: '账号认证 · 其他接口', endpoint: `${method} /api/auth/*`, isPollNoise: false }
  }

  // 1. 磁力流媒体
  if (pathname.startsWith('/api/magnet/')) {
    if (pathname === '/api/magnet/status') return { feature: '磁力播放 · 状态检测', endpoint: 'GET /api/magnet/status', isPollNoise: false }
    if (pathname === '/api/magnet/auth') return { feature: '磁力播放 · 口令验证', endpoint: 'POST /api/magnet/auth', isPollNoise: false }
    if (pathname === '/api/magnet/tasks' && method === 'POST') return { feature: '磁力播放 · 解析任务', endpoint: 'POST /api/magnet/tasks', isPollNoise: false }
    if (pathname === '/api/magnet/tasks' && method === 'GET') return { feature: '磁力播放 · 进度查询', endpoint: 'GET /api/magnet/tasks', isPollNoise: true }
    if (pathname === '/api/magnet/cache/clear') return { feature: '磁力播放 · 清空缓存', endpoint: 'POST /api/magnet/cache/clear', isPollNoise: false }
    if (/^\/api\/magnet\/tasks\/[a-f0-9]{40}\/stop$/i.test(pathname)) return { feature: '磁力播放 · 停止下载', endpoint: 'POST /api/magnet/tasks/:hash/stop', isPollNoise: false }
    if (/^\/api\/magnet\/tasks\/[a-f0-9]{40}$/i.test(pathname)) return { feature: '磁力播放 · 删除任务', endpoint: 'DELETE /api/magnet/tasks/:hash', isPollNoise: false }
    if (pathname.startsWith('/api/magnet/stream/')) return { feature: '磁力播放 · 原生流媒', endpoint: 'GET /api/magnet/stream', isPollNoise: false }
    if (pathname.startsWith('/api/magnet/transcode/')) return { feature: '磁力播放 · FFmpeg转码', endpoint: 'GET /api/magnet/transcode', isPollNoise: false }
    if (pathname.startsWith('/api/magnet/subtitle/')) return { feature: '磁力播放 · 字幕提取', endpoint: 'GET /api/magnet/subtitle', isPollNoise: false }
    return { feature: '磁力播放 · 其他接口', endpoint: `${method} /api/magnet/*`, isPollNoise: false }
  }

  // 2. 文字转语音
  if (pathname.startsWith('/api/tts/')) {
    if (pathname === '/api/tts/synthesize') return { feature: '文字转语音 · 合成MP3', endpoint: 'POST /api/tts/synthesize', isPollNoise: false }
    if (pathname === '/api/tts/auth') return { feature: '文字转语音 · 口令解锁', endpoint: 'POST /api/tts/auth', isPollNoise: false }
    if (pathname === '/api/tts/preview') return { feature: '文字转语音 · 试听样音', endpoint: 'GET /api/tts/preview', isPollNoise: false }
    if (pathname === '/api/tts/voices') return { feature: '文字转语音 · 音色列表', endpoint: 'GET /api/tts/voices', isPollNoise: false }
    if (pathname === '/api/tts/status') return { feature: '文字转语音 · 状态检测', endpoint: 'GET /api/tts/status', isPollNoise: false }
    return { feature: '文字转语音 · 其他接口', endpoint: `${method} /api/tts/*`, isPollNoise: false }
  }

  // 2.5 视频与直播流代理
  if (pathname.startsWith('/api/stream/')) {
    if (pathname === '/api/stream/proxy') return { feature: '视频直播 · 跨域代理', endpoint: 'GET /api/stream/proxy', isPollNoise: true }
    if (pathname === '/api/stream/auth') return { feature: '视频直播 · 代理口令', endpoint: 'POST /api/stream/auth', isPollNoise: false }
    if (pathname === '/api/stream/status') return { feature: '视频直播 · 状态检测', endpoint: 'GET /api/stream/status', isPollNoise: false }
    return { feature: '视频直播 · 其他接口', endpoint: `${method} /api/stream/*`, isPollNoise: false }
  }

  // 3. 网速测试
  if (pathname.startsWith('/api/speedtest/')) {
    if (pathname === '/api/speedtest/down') return { feature: '网速测试 · 下行测速', endpoint: 'GET /api/speedtest/down', isPollNoise: false }
    if (pathname === '/api/speedtest/up') return { feature: '网速测试 · 上行测速', endpoint: 'POST /api/speedtest/up', isPollNoise: false }
    if (pathname === '/api/speedtest/ping') return { feature: '网速测试 · 延迟探针', endpoint: 'GET /api/speedtest/ping', isPollNoise: true }
    return { feature: '网速测试 · 其他', endpoint: `${method} /api/speedtest/*`, isPollNoise: false }
  }

  // 4. 竞彩赛果
  if (pathname === '/api/sporttery/results' || pathname === '/api/matches/results') {
    return { feature: '竞彩赛果 · 数据查询', endpoint: 'GET /api/sporttery/results', isPollNoise: false }
  }

  // 4.5 倒数日与纪念日云端提醒
  if (pathname === '/api/countdowns' || pathname.startsWith('/api/countdowns/')) {
    if (pathname === '/api/countdowns' && method === 'GET') {
      return { feature: '倒数日 · 列表加载', endpoint: 'GET /api/countdowns', isPollNoise: true }
    }
    if (pathname.endsWith('/test')) {
      return { feature: '倒数日 · 测试提醒', endpoint: 'POST /api/countdowns/:id/test', isPollNoise: false }
    }
    return { feature: '倒数日 · 云端管理', endpoint: `${method} /api/countdowns`, isPollNoise: false }
  }

  // 4.6 开发者 API 代理与 WS/WSS 探测
  if (pathname === '/api/dev/proxy') {
    return { feature: '接口测试 · HTTP 代理', endpoint: 'POST /api/dev/proxy', isPollNoise: false }
  }
  if (pathname === '/api/dev/ws-probe') {
    return { feature: '接口测试 · WS/WSS 探测', endpoint: 'POST /api/dev/ws-probe', isPollNoise: false }
  }

  // 4.7 WebDAV 代理转发
  if (pathname.startsWith('/api/webdav/')) {
    if (pathname === '/api/webdav/test') return { feature: 'WebDAV · 连接测试', endpoint: 'POST /api/webdav/test', isPollNoise: false }
    if (pathname === '/api/webdav/list') return { feature: 'WebDAV · 浏览目录', endpoint: 'POST /api/webdav/list', isPollNoise: false }
    if (pathname === '/api/webdav/upload') return { feature: 'WebDAV · 上传文件', endpoint: 'POST /api/webdav/upload', isPollNoise: false }
    if (pathname === '/api/webdav/download') return { feature: 'WebDAV · 下载预览', endpoint: 'POST /api/webdav/download', isPollNoise: false }
    return { feature: 'WebDAV · 文件管理', endpoint: `POST ${pathname}`, isPollNoise: false }
  }

  // 5. 运维统计与管理后台
  if (pathname.startsWith('/api/admin/logs')) {
    return { feature: '系统运维 · 日志统计', endpoint: `${method} ${pathname}`, isPollNoise: method === 'GET' }
  }
  if (pathname.startsWith('/api/admin/alerts')) {
    return { feature: '管理后台 · 平台预警', endpoint: `${method} ${pathname}`, isPollNoise: method === 'GET' }
  }
  if (pathname.startsWith('/api/admin/')) {
    return { feature: '管理后台 · 运维操作', endpoint: `${method} ${pathname}`, isPollNoise: method === 'GET' }
  }

  // 6. 局域网 WebSocket 信令
  if (pathname === '/ws/lan') {
    const ch = parsedUrl?.searchParams?.get('channel') || 'transfer'
    const labelMap = {
      transfer: '隔空快传',
      screen: '无线投屏',
      clipboard: '共享剪贴板',
      chat: '临时聊天室',
      call: '语音视频对讲',
    }
    return {
      feature: `局域网互联 · ${labelMap[ch] || ch}`,
      endpoint: `WS /ws/lan?channel=${ch}`,
      isPollNoise: false,
    }
  }

  // 7. 工具页面访问（SPA 直达路由）
  const toolMatch = pathname.match(/^\/tools\/([a-z0-9-]+)$/i)
  if (toolMatch) {
    return { feature: `工具页 · ${toolMatch[1]}`, endpoint: `GET /tools/${toolMatch[1]}`, isPollNoise: false }
  }
  const catMatch = pathname.match(/^\/category\/([a-z0-9-]+)$/i)
  if (catMatch) {
    return { feature: `分类页 · ${catMatch[1]}`, endpoint: `GET /category/${catMatch[1]}`, isPollNoise: false }
  }
  if (pathname === '/' || pathname === '/index.html') {
    return { feature: '首页访问', endpoint: 'GET /', isPollNoise: false }
  }
  if (pathname === '/healthz') {
    return { feature: '健康检查', endpoint: 'GET /healthz', isPollNoise: true }
  }
  if (pathname.startsWith('/api/')) {
    return { feature: '未知 API 路径', endpoint: `${method} ${pathname}`, isPollNoise: false }
  }
  return { feature: '静态资源/其他页面', endpoint: `${method} ${pathname}`, isPollNoise: false }
}

/** 精简 User-Agent，方便日志一眼看清终端类型 */
function simplifyUserAgent(ua) {
  const s = String(ua || '')
  if (!s) return 'unknown'
  const browser =
    s.includes('Edg/') ? 'Edge'
    : s.includes('Chrome/') ? 'Chrome'
    : s.includes('Firefox/') ? 'Firefox'
    : s.includes('Safari/') && !s.includes('Chrome') ? 'Safari'
    : s.includes('PotPlayer') ? 'PotPlayer'
    : s.includes('VLC') ? 'VLC'
    : s.includes('IINA') ? 'IINA'
    : s.includes('curl/') ? 'curl'
    : s.slice(0, 24)
  const os =
    s.includes('Windows') ? 'Win'
    : s.includes('Mac OS X') || s.includes('Macintosh') ? 'macOS'
    : s.includes('iPhone') || s.includes('iPad') ? 'iOS'
    : s.includes('Android') ? 'Android'
    : s.includes('Linux') ? 'Linux'
    : ''
  return os ? `${browser}/${os}` : browser
}

/** 构造空白每日统计结构（含按功能、按 IP、按登录用户三维聚合） */
function createEmptyDayStats(dateStr) {
  return {
    date: dateStr,
    updatedAt: formatLocalDateTime(),
    totalRequests: 0,
    byFeature: {},
    byIp: {},
    byUser: {},
  }
}

/** 创建服务端访问日志与统计管理器 */
export function createAccessLogger(options) {
  const {
    enabled = true,
    dir,
    retentionDays = 14,
    consoleOutput = true,
    logStaticAssets = false,
    statsToken = '',
    trustProxy = false,
    resolveUser = null,
    onEvent = null,
  } = options

  let currentDate = formatLocalDate()
  let dayStats = createEmptyDayStats(currentDate)
  let dirty = false
  const recentRecords = [] // 内存中保留最近 200 条记录供快速查询
  const MAX_RECENT = 200

  function getJsonlPath(dateStr) {
    return path.join(dir, `access-${dateStr}.jsonl`)
  }

  function getStatsPath(dateStr) {
    return path.join(dir, `stats-${dateStr}.json`)
  }

  /** 启动时确保日志目录存在、续接当日统计、并清扫过期旧日志 */
  function initSync() {
    if (!enabled) return
    try {
      fs.mkdirSync(dir, { recursive: true })
      const todayFile = getStatsPath(currentDate)
      if (fs.existsSync(todayFile)) {
        const parsed = JSON.parse(fs.readFileSync(todayFile, 'utf8'))
        if (parsed && parsed.date === currentDate && parsed.byIp && parsed.byFeature) {
          if (!parsed.byUser || typeof parsed.byUser !== 'object') {
            parsed.byUser = {}
          }
          dayStats = parsed
        }
      }
      cleanupExpiredLogsSync()
    } catch (err) {
      console.warn('[AccessLogger] 初始化日志目录失败:', err.message)
    }
  }

  /** 清理超过 retentionDays 天的旧日志文件（严控磁盘占用） */
  function cleanupExpiredLogsSync() {
    if (!enabled) return
    const cutoffMs = Date.now() - Math.max(1, retentionDays) * 24 * 60 * 60 * 1000
    try {
      for (const name of fs.readdirSync(dir)) {
        const m = name.match(/^(?:access|stats)-(\d{4}-\d{2}-\d{2})\.(?:jsonl|json)$/)
        if (!m) continue
        const fileDateMs = Date.parse(`${m[1]}T00:00:00`)
        if (Number.isFinite(fileDateMs) && fileDateMs < cutoffMs) {
          fs.rmSync(path.join(dir, name), { force: true })
        }
      }
    } catch {
      // 忽略单个文件删除失败
    }
  }

  /** 将内存聚合统计安全刷盘（原子写入防中断损坏） */
  function flushStatsSync() {
    if (!enabled || !dirty) return
    dirty = false
    dayStats.updatedAt = formatLocalDateTime()
    const target = getStatsPath(currentDate)
    const tmp = `${target}.tmp`
    try {
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(tmp, JSON.stringify(dayStats, null, 2), 'utf8')
      fs.renameSync(tmp, target)
    } catch {
      // Windows 极少数重命名占用时直接覆盖写
      try {
        fs.writeFileSync(target, JSON.stringify(dayStats, null, 2), 'utf8')
      } catch {
        // 忽略
      }
    }
  }

  /** 检测跨天并切换日志文件 */
  function rotateIfNeeded(now) {
    const today = formatLocalDate(now)
    if (today !== currentDate) {
      flushStatsSync()
      currentDate = today
      dayStats = createEmptyDayStats(currentDate)
      cleanupExpiredLogsSync()
    }
  }

  /** 判断是否忽略静态碎片文件 */
  function shouldSkip(pathname, statusCode) {
    if (logStaticAssets) return false
    // 4xx/5xx 异常请求一律记录，便于排查扫描与越权尝试
    if (statusCode >= 400) return false
    const ext = path.extname(pathname).toLowerCase()
    if (ext && STATIC_NOISE_EXTS.has(ext)) return true
    if (pathname === '/sw.js' || pathname === '/registerSW.js' || pathname === '/robots.txt') {
      return true
    }
    return false
  }

  /** 记录一条访问事件（HTTP 或 WebSocket，自动关联登录用户并联动预警引擎） */
  function recordEvent({ ip, method, rawUrl, pathname, parsedUrl, statusCode, durationMs, bytes, userAgent, user }) {
    if (shouldSkip(pathname, statusCode)) return

    const now = new Date()
    const timeStr = formatLocalDateTime(now)
    const { feature, endpoint, isPollNoise } = classifyFeature(method, pathname, parsedUrl)
    const safeUrl = sanitizeRequestTarget(rawUrl)
    const uaShort = simplifyUserAgent(userAgent)

    const userId = user?.id ? Number(user.id) : null
    const userEmail = user?.email ? String(user.email) : ''
    const userNickname = user?.nickname ? String(user.nickname) : ''
    const userRole = user?.role ? String(user.role) : ''

    const entry = {
      time: timeStr,
      ip,
      method,
      path: safeUrl,
      feature,
      status: statusCode,
      durationMs: Math.round(durationMs),
      bytes: bytes || 0,
      ua: uaShort,
      userId,
      userEmail,
      userNickname,
      userRole,
    }

    // 无论文件日志是否开启，均将实时事件推送给平台预警引擎（静默捕获异常）
    if (typeof onEvent === 'function' && method !== 'WS') {
      try {
        onEvent(entry)
      } catch {
        // 忽略预警回调异常
      }
    }

    if (!enabled) return
    rotateIfNeeded(now)

    // 1. 更新按功能、按 IP 与按登录用户三维聚合统计
    dayStats.totalRequests += 1
    if (!dayStats.byUser) dayStats.byUser = {}

    if (!dayStats.byFeature[feature]) {
      dayStats.byFeature[feature] = { count: 0, ips: [], users: [], lastAt: timeStr }
    }
    const featEntry = dayStats.byFeature[feature]
    if (!Array.isArray(featEntry.users)) featEntry.users = []
    featEntry.count += 1
    featEntry.lastAt = timeStr
    if (!featEntry.ips.includes(ip) && featEntry.ips.length < 500) {
      featEntry.ips.push(ip)
    }
    if (userEmail && !featEntry.users.includes(userEmail) && featEntry.users.length < 500) {
      featEntry.users.push(userEmail)
    }

    if (!dayStats.byIp[ip]) {
      dayStats.byIp[ip] = {
        totalCount: 0,
        errorCount: 0,
        authFailCount: 0,
        firstSeen: timeStr,
        lastSeen: timeStr,
        lastUa: uaShort,
        users: [],
        features: {},
        endpoints: {},
      }
    }
    const ipEntry = dayStats.byIp[ip]
    if (!Array.isArray(ipEntry.users)) ipEntry.users = []
    ipEntry.totalCount += 1
    ipEntry.lastSeen = timeStr
    ipEntry.lastUa = uaShort
    if (userEmail && !ipEntry.users.includes(userEmail) && ipEntry.users.length < 50) {
      ipEntry.users.push(userEmail)
    }
    if (statusCode === 401 || statusCode === 403) ipEntry.authFailCount += 1
    else if (statusCode >= 400) ipEntry.errorCount += 1

    if (!ipEntry.features[feature]) {
      ipEntry.features[feature] = { count: 0, lastAt: timeStr }
    }
    ipEntry.features[feature].count += 1
    ipEntry.features[feature].lastAt = timeStr
    ipEntry.endpoints[endpoint] = (ipEntry.endpoints[endpoint] || 0) + 1

    // 按用户聚合（已登录用户按 email 聚合，未登录归入 __guest__）
    const userKey = userEmail || '__guest__'
    if (!dayStats.byUser[userKey]) {
      dayStats.byUser[userKey] = {
        userId,
        email: userEmail,
        nickname: userNickname || (userEmail ? userEmail.split('@')[0] : '未登录游客'),
        role: userRole || (userEmail ? 'user' : 'guest'),
        totalCount: 0,
        errorCount: 0,
        authFailCount: 0,
        firstSeen: timeStr,
        lastSeen: timeStr,
        lastIp: ip,
        ips: [],
        features: {},
      }
    }
    const userEntry = dayStats.byUser[userKey]
    if (userNickname) userEntry.nickname = userNickname
    if (userRole) userEntry.role = userRole
    if (userId) userEntry.userId = userId
    userEntry.totalCount += 1
    userEntry.lastSeen = timeStr
    userEntry.lastIp = ip
    if (!userEntry.ips.includes(ip) && userEntry.ips.length < 100) {
      userEntry.ips.push(ip)
    }
    if (statusCode === 401 || statusCode === 403) userEntry.authFailCount += 1
    else if (statusCode >= 400) userEntry.errorCount += 1
    if (!userEntry.features[feature]) {
      userEntry.features[feature] = { count: 0, lastAt: timeStr }
    }
    userEntry.features[feature].count += 1
    userEntry.features[feature].lastAt = timeStr
    dirty = true

    // 2. 高频轮询（如磁力 2.5s 进度查询、ping、会话检测）照常记入汇总次数，但默认不刷爆控制台与明细（除非出错）
    if (isPollNoise && statusCode < 400) return

    recentRecords.unshift(entry)
    if (recentRecords.length > MAX_RECENT) recentRecords.length = MAX_RECENT

    // 异步追加写入每日 JSONL 明细文件
    fsp.appendFile(getJsonlPath(currentDate), `${JSON.stringify(entry)}\n`, 'utf8').catch(() => {})

    if (consoleOutput) {
      const statusTag = statusCode >= 400 ? `!${statusCode}` : String(statusCode)
      const whoTag = userEmail ? `${userNickname || userEmail}(${userEmail})` : '游客'
      console.log(
        `[${timeStr}] ${ip} | ${whoTag} | ${feature} | ${method} ${safeUrl} -> ${statusTag} (${entry.durationMs}ms) [${uaShort}]`,
      )
    }
  }

  /** 安全解析当前请求的登录用户（永不抛出异常） */
  function safeResolveUser(req) {
    if (typeof resolveUser !== 'function') return null
    try {
      return resolveUser(req) || null
    } catch {
      return null
    }
  }

  /** 包装 HTTP 请求自动记录耗时、状态码与登录用户 */
  function attachHttpRequest(req, res, pathname, parsedUrl) {
    if (!enabled && typeof onEvent !== 'function') return
    const startHr = process.hrtime.bigint()
    const ip = extractClientIp(req, trustProxy)
    const method = req.method || 'GET'
    const rawUrl = req.url || '/'
    const userAgent = req.headers['user-agent'] || ''
    // 请求开始时捕获用户身份（确保退出登录 /api/auth/logout 也能准确记录是谁退出）
    const initialUser = safeResolveUser(req)

    res.once('finish', () => {
      const durationMs = Number(process.hrtime.bigint() - startHr) / 1e6
      const contentLen = Number(res.getHeader('content-length')) || 0
      const resolvedUser = initialUser || safeResolveUser(req)
      recordEvent({
        ip,
        method,
        rawUrl,
        pathname,
        parsedUrl,
        statusCode: res.statusCode || 200,
        durationMs,
        bytes: contentLen,
        userAgent,
        user: resolvedUser,
      })
    })
  }

  /** 记录 WebSocket 连接事件 */
  function logWsConnect(req) {
    if (!enabled) return
    try {
      const parsedUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`)
      recordEvent({
        ip: extractClientIp(req, trustProxy),
        method: 'WS',
        rawUrl: req.url || '/ws/lan',
        pathname: parsedUrl.pathname,
        parsedUrl,
        statusCode: 101,
        durationMs: 0,
        bytes: 0,
        userAgent: req.headers['user-agent'] || '',
        user: safeResolveUser(req),
      })
    } catch {
      // 忽略异常 URL
    }
  }

  /** 校验查看日志接口权限（已登录管理员直接放行；兼容 X-Log-Token 口令或本机环回访问） */
  function verifyStatsAccess(req, parsedUrl) {
    const authUser = safeResolveUser(req)
    if (authUser && authUser.role === 'admin') return true

    const ip = extractClientIp(req, trustProxy)
    if (statsToken) {
      const candidate =
        String(req.headers['x-log-token'] || '').trim() ||
        String(parsedUrl.searchParams.get('token') || '').trim()
      if (!candidate) return false
      const a = Buffer.from(candidate, 'utf8')
      const b = Buffer.from(statsToken, 'utf8')
      if (a.length !== b.length) return false
      return crypto.timingSafeEqual(a, b)
    }
    return isLoopbackIp(ip)
  }

  /** 列出当前日志目录中已保存的所有日期清单（按日期倒序） */
  function listAvailableDates() {
    const set = new Set([currentDate])
    try {
      for (const name of fs.readdirSync(dir)) {
        const m = name.match(/^(?:stats|access)-(\d{4}-\d{2}-\d{2})\.(?:json|jsonl)$/)
        if (m?.[1]) set.add(m[1])
      }
    } catch {
      // 忽略目录未创建
    }
    return [...set].sort().reverse()
  }

  /** 处理运维日志统计与明细查询接口 GET /api/admin/logs/summary & /api/admin/logs/entries */
  function handleAdminRoutes(req, res, pathname, parsedUrl) {
    if (!pathname.startsWith('/api/admin/logs/')) return false
    if (req.method !== 'GET') return false

    if (!verifyStatsAccess(req, parsedUrl)) {
      sendJson(req, res, 401, {
        code: 401,
        message: '需要管理员账号登录权限（或提供运维口令 X-Log-Token）',
      })
      return true
    }

    // 1. 按天聚合汇总接口
    if (pathname === '/api/admin/logs/summary') {
      const reqDate = (parsedUrl.searchParams.get('date') || currentDate).trim()
      const recentLimit = Math.min(200, Math.max(0, Number(parsedUrl.searchParams.get('recent')) || 30))

      if (!/^\d{4}-\d{2}-\d{2}$/.test(reqDate)) {
        sendJson(req, res, 400, { code: 400, message: 'date 参数格式必须为 YYYY-MM-DD' })
        return true
      }

      let statsData = null
      if (reqDate === currentDate) {
        const byUser = dayStats.byUser || {}
        const loggedInUsers = Object.keys(byUser).filter((k) => k !== '__guest__').length
        statsData = {
          ...dayStats,
          byUser,
          uniqueIps: Object.keys(dayStats.byIp).length,
          uniqueUsers: loggedInUsers,
        }
      } else {
        const target = getStatsPath(reqDate)
        if (fs.existsSync(target)) {
          try {
            const parsed = JSON.parse(fs.readFileSync(target, 'utf8'))
            const byUser = parsed.byUser || {}
            const loggedInUsers = Object.keys(byUser).filter((k) => k !== '__guest__').length
            statsData = {
              ...parsed,
              byUser,
              uniqueIps: Object.keys(parsed.byIp || {}).length,
              uniqueUsers: loggedInUsers,
            }
          } catch {
            statsData = null
          }
        }
      }

      sendJson(req, res, 200, {
        enabled,
        logDir: dir,
        retentionDays,
        date: reqDate,
        availableDates: listAvailableDates(),
        stats: statsData,
        recent: reqDate === currentDate ? recentRecords.slice(0, recentLimit) : [],
      })
      return true
    }

    // 2. 分页与多维筛选日志明细接口 GET /api/admin/logs/entries
    if (pathname === '/api/admin/logs/entries') {
      const reqDate = (parsedUrl.searchParams.get('date') || currentDate).trim()
      if (!/^\d{4}-\d{2}-\d{2}$/.test(reqDate)) {
        sendJson(req, res, 400, { code: 400, message: 'date 参数格式必须为 YYYY-MM-DD' })
        return true
      }

      const userFilter = String(parsedUrl.searchParams.get('user') || 'all').trim().toLowerCase()
      const statusFilter = String(parsedUrl.searchParams.get('status') || 'all').trim().toLowerCase()
      const q = String(parsedUrl.searchParams.get('q') || '').trim().toLowerCase()
      const page = Math.max(1, Number(parsedUrl.searchParams.get('page')) || 1)
      const pageSize = Math.max(10, Math.min(200, Number(parsedUrl.searchParams.get('pageSize')) || 50))

      const filePath = getJsonlPath(reqDate)
      let allEntries = []
      if (fs.existsSync(filePath)) {
        try {
          const lines = fs.readFileSync(filePath, 'utf8').split('\n')
          // 倒序读取（最新记录在前）
          for (let i = lines.length - 1; i >= 0; i--) {
            const raw = lines[i].trim()
            if (!raw) continue
            try {
              allEntries.push(JSON.parse(raw))
            } catch {
              // 忽略损坏单行
            }
          }
        } catch {
          allEntries = []
        }
      } else if (reqDate === currentDate) {
        allEntries = [...recentRecords]
      }

      // 过滤条件
      const filtered = allEntries.filter((e) => {
        const email = String(e.userEmail || '').toLowerCase()
        const nick = String(e.userNickname || '').toLowerCase()
        const status = Number(e.status || 200)

        if (userFilter === 'logged_in' && !email) return false
        if (userFilter === 'guest' && email) return false
        if (userFilter !== 'all' && userFilter !== 'logged_in' && userFilter !== 'guest') {
          if (email !== userFilter) return false
        }

        if (statusFilter === '2xx' && status >= 400) return false
        if (statusFilter === 'error' && status < 400) return false
        if (statusFilter === 'auth' && status !== 401 && status !== 403 && status !== 429) return false
        if (statusFilter === '5xx' && status < 500) return false

        if (q) {
          const hay = `${e.ip || ''} ${e.path || ''} ${e.feature || ''} ${email} ${nick} ${e.ua || ''} ${e.method || ''}`.toLowerCase()
          if (!hay.includes(q)) return false
        }
        return true
      })

      const total = filtered.length
      const start = (page - 1) * pageSize
      const pageEntries = filtered.slice(start, start + pageSize)

      sendJson(req, res, 200, {
        ok: true,
        date: reqDate,
        total,
        page,
        pageSize,
        entries: pageEntries,
      })
      return true
    }

    return false
  }

  initSync()

  // 每 15 秒将内存统计刷盘一次，避免高频磁盘 IO 同时保证数据新鲜
  const flushTimer = enabled
    ? setInterval(() => {
        flushStatsSync()
      }, 15 * 1000)
    : null
  flushTimer?.unref()

  return {
    attachHttpRequest,
    logWsConnect,
    handleAdminRoutes,
    flushStatsSync,
    getSummary() {
      return {
        enabled,
        dir,
        retentionDays,
        todayRequests: dayStats.totalRequests,
        todayUniqueIps: Object.keys(dayStats.byIp).length,
      }
    },
    close() {
      if (flushTimer) clearInterval(flushTimer)
      flushStatsSync()
    },
  }
}
