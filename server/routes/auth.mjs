/**
 * 轻匣（LiteBox）邮箱认证与会话路由模块（零第三方依赖）
 *
 * 暴露接口：
 * - GET   /api/auth/status          获取认证模块就绪状态、发信配置摘要与当前登录用户
 * - POST  /api/auth/send-code       发送 6 位邮箱验证码（register / login / reset，含 60s 冷却与按 IP 日限额）
 * - POST  /api/auth/register        邮箱 + 验证码 + 密码注册账号并签发 HttpOnly Cookie 会话
 * - POST  /api/auth/login           邮箱 + 密码 或 邮箱 + 验证码登录
 * - POST  /api/auth/reset-password  通过邮箱验证码重置密码并吊销旧会话
 * - POST  /api/auth/logout          退出登录并吊销当前会话
 * - GET   /api/auth/me              获取当前登录用户信息
 * - PATCH /api/auth/profile         修改昵称或修改密码
 * - POST  /api/auth/test-email      管理员一键发送测试通知邮件，快速验证 Resend / SMTP 配置
 *
 * 导出 resolveAuthUser(req) 供后续「倒数日提醒」「平台预警」等业务路由直接复用鉴权。
 */

import crypto from 'node:crypto'
import { promisify } from 'node:util'
import { serverConfig } from '../lib/config.mjs'
import { getDb } from '../lib/db.mjs'
import { sendJson } from '../lib/http.mjs'
import { extractClientIp } from '../lib/logger.mjs'
import {
  getMailStatus,
  sendNotificationEmail,
  sendVerificationCodeEmail,
} from '../lib/mailer.mjs'
import { dispatchAdminNotification } from '../lib/notify.mjs'

const scryptAsync = promisify(crypto.scrypt)

const COOKIE_NAME = 'litebox_sid'
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/
const MAX_BODY_BYTES = 16 * 1024
const CODE_COOLDOWN_MS = 60 * 1000
const CODE_MAX_ATTEMPTS = 5
const LAST_SEEN_THROTTLE_MS = 5 * 60 * 1000

/** 读取并解析 JSON 请求体（带大小限制防止恶意大包） */
async function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let total = 0
    req.on('data', (chunk) => {
      total += chunk.length
      if (total > MAX_BODY_BYTES) {
        reject(new Error('请求体过大'))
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

/** 解析请求头中的 Cookie */
function parseCookies(req) {
  const header = req.headers.cookie
  const map = new Map()
  if (!header || typeof header !== 'string') return map
  for (const part of header.split(';')) {
    const idx = part.indexOf('=')
    if (idx === -1) continue
    const key = part.slice(0, idx).trim()
    const val = part.slice(idx + 1).trim()
    if (key) map.set(key, decodeURIComponent(val))
  }
  return map
}

/** 判断当前请求是否经由 HTTPS 访问（兼容反代 X-Forwarded-Proto） */
function isSecureRequest(req) {
  if (req.socket?.encrypted) return true
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase()
  return proto === 'https'
}

/** 构造 HttpOnly 会话 Cookie */
function buildSessionCookie(req, token, maxAgeSec) {
  const parts = [
    `${COOKIE_NAME}=${encodeURIComponent(token)}`,
    'HttpOnly',
    'Path=/',
    'SameSite=Lax',
    `Max-Age=${maxAgeSec}`,
  ]
  if (isSecureRequest(req)) parts.push('Secure')
  return parts.join('; ')
}

/** 构造清空会话的 Set-Cookie */
function buildClearCookie(req) {
  const parts = [`${COOKIE_NAME}=`, 'HttpOnly', 'Path=/', 'SameSite=Lax', 'Max-Age=0']
  if (isSecureRequest(req)) parts.push('Secure')
  return parts.join('; ')
}

/** 计算 SHA-256 十六进制摘要 */
function sha256Hex(str) {
  return crypto.createHash('sha256').update(str).digest('hex')
}

/** 使用 scrypt 派生带随机盐的密码哈希 */
async function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex')
  const derived = await scryptAsync(password, salt, 64)
  return `scrypt$${salt}$${Buffer.from(derived).toString('hex')}`
}

/** 常量时间校验密码 */
async function verifyPassword(password, storedHash) {
  const parts = String(storedHash || '').split('$')
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false
  const [, salt, hexKey] = parts
  const expected = Buffer.from(hexKey, 'hex')
  const derived = Buffer.from(await scryptAsync(password, salt, expected.length))
  if (derived.length !== expected.length) return false
  return crypto.timingSafeEqual(derived, expected)
}

/** 生成 6 位纯数字随机验证码 */
function generateCode6() {
  return String(crypto.randomInt(0, 1_000_000)).padStart(6, '0')
}

/** 计算验证码哈希（绑定邮箱与用途，防止跨场景复用） */
function hashEmailCode(email, purpose, code) {
  return sha256Hex(`${email.toLowerCase()}:${purpose}:${code}`)
}

/** 规范化邮箱 */
function normalizeEmail(raw) {
  return String(raw || '').trim().toLowerCase()
}

/** 格式化面向前端的安全用户对象（绝不暴露密码哈希） */
function formatUser(row) {
  if (!row) return null
  const email = String(row.email || '')
  return {
    id: Number(row.id),
    email,
    nickname: String(row.nickname || '').trim() || email.split('@')[0],
    role: String(row.role || 'user'),
    emailVerified: Boolean(row.email_verified),
    createdAt: Number(row.created_at),
    lastLoginAt: row.last_login_at ? Number(row.last_login_at) : null,
  }
}

/** 创建新会话并写入 SQLite */
function createSession(db, userId, req) {
  const token = crypto.randomBytes(32).toString('hex')
  const tokenHash = sha256Hex(token)
  const now = Date.now()
  const maxAgeSec = serverConfig.auth.sessionDays * 86400
  const expiresAt = now + maxAgeSec * 1000
  const ip = extractClientIp(req, serverConfig.trustProxy)
  const ua = String(req.headers['user-agent'] || '').slice(0, 200)

  db.prepare(
    `INSERT INTO sessions (token_hash, user_id, ip, user_agent, created_at, expires_at, last_seen_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(tokenHash, userId, ip, ua, now, expiresAt, now)

  return { token, tokenHash, maxAgeSec }
}

/** 校验并消费 6 位邮箱验证码 */
function verifyAndConsumeCode(db, email, purpose, code) {
  const cleanCode = String(code || '').trim()
  if (!/^\d{6}$/.test(cleanCode)) {
    return { ok: false, message: '请输入 6 位数字验证码' }
  }

  const now = Date.now()
  const row = db
    .prepare(
      `SELECT id, code_hash, attempts, expires_at
       FROM email_codes
       WHERE email = ? AND purpose = ? AND consumed_at IS NULL AND expires_at > ?
       ORDER BY created_at DESC
       LIMIT 1`,
    )
    .get(email, purpose, now)

  if (!row) {
    return { ok: false, message: '验证码不存在或已过期，请重新获取' }
  }

  if (Number(row.attempts) >= CODE_MAX_ATTEMPTS) {
    db.prepare('UPDATE email_codes SET consumed_at = ? WHERE id = ?').run(now, row.id)
    return { ok: false, message: '验证码错误次数过多，请重新获取' }
  }

  const expectedBuf = Buffer.from(String(row.code_hash), 'hex')
  const actualBuf = Buffer.from(hashEmailCode(email, purpose, cleanCode), 'hex')
  const matched =
    expectedBuf.length === actualBuf.length && crypto.timingSafeEqual(expectedBuf, actualBuf)

  if (!matched) {
    const nextAttempts = Number(row.attempts) + 1
    if (nextAttempts >= CODE_MAX_ATTEMPTS) {
      db.prepare('UPDATE email_codes SET attempts = ?, consumed_at = ? WHERE id = ?').run(
        nextAttempts,
        now,
        row.id,
      )
      return { ok: false, message: '验证码错误次数过多，请重新获取' }
    }
    db.prepare('UPDATE email_codes SET attempts = ? WHERE id = ?').run(nextAttempts, row.id)
    return { ok: false, message: '验证码不正确，请核对后重试' }
  }

  // 一次性消费，防止重放
  db.prepare('UPDATE email_codes SET consumed_at = ? WHERE id = ?').run(now, row.id)
  return { ok: true }
}

/**
 * 公共鉴权辅助函数：从请求 Cookie 解析当前登录用户
 * 供后续「倒数日」「平台预警」等需要用户身份的业务路由直接调用
 */
export function resolveAuthUser(req) {
  if (!serverConfig.auth.enabled) return null
  const db = getDb()
  if (!db) return null

  const cookies = parseCookies(req)
  const token = cookies.get(COOKIE_NAME)
  if (!token || token.length < 32) return null

  const tokenHash = sha256Hex(token)
  const now = Date.now()
  const row = db
    .prepare(
      `SELECT u.id, u.email, u.nickname, u.role, u.email_verified, u.created_at, u.last_login_at,
              s.expires_at, s.last_seen_at, s.token_hash
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > ?`,
    )
    .get(tokenHash, now)

  if (!row) return null

  // 节流刷新最近活跃时间，避免每次静态/API 请求都写库
  if (now - Number(row.last_seen_at || 0) > LAST_SEEN_THROTTLE_MS) {
    try {
      db.prepare('UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?').run(now, tokenHash)
    } catch {
      // 忽略写入异常
    }
  }

  return formatUser(row)
}

/** 返回认证模块状态摘要（供 /healthz 与启动日志展示） */
export function getAuthSummary() {
  const db = getDb()
  const enabled = Boolean(serverConfig.auth.enabled)
  const ready = Boolean(enabled && db)
  const mail = getMailStatus()
  return {
    enabled,
    ready,
    allowRegister: Boolean(serverConfig.auth.allowRegister),
    sessionDays: serverConfig.auth.sessionDays,
    mailProvider: mail.provider,
    mailConfigured: mail.configured,
  }
}

/** 处理所有 /api/auth/* 路由 */
export async function handleAuthRoutes(req, res, pathname) {
  if (!pathname.startsWith('/api/auth/')) return false

  const db = getDb()
  const enabled = Boolean(serverConfig.auth.enabled)
  const ready = Boolean(enabled && db)
  const mailStatus = getMailStatus()

  // 1. 状态探针（始终返回 200，供前端判断是否展示登录入口并静默恢复会话）
  if (pathname === '/api/auth/status' && req.method === 'GET') {
    const user = ready ? resolveAuthUser(req) : null
    sendJson(req, res, 200, {
      enabled,
      ready,
      allowRegister: Boolean(serverConfig.auth.allowRegister),
      mail: mailStatus,
      user,
    })
    return true
  }

  // 其余接口要求认证服务与 SQLite 均已就绪
  if (!ready) {
    sendJson(req, res, 503, {
      code: 503,
      message: enabled
        ? 'SQLite 数据库未就绪（需 Node.js ≥ 22.5），账号功能暂不可用'
        : '管理员已关闭账号登录功能',
    })
    return true
  }

  // 2. 获取当前登录态
  if (pathname === '/api/auth/me' && req.method === 'GET') {
    const user = resolveAuthUser(req)
    if (!user) {
      sendJson(req, res, 401, { code: 401, message: '尚未登录或登录已过期' })
      return true
    }
    sendJson(req, res, 200, { ok: true, user })
    return true
  }

  // 3. 退出登录
  if (pathname === '/api/auth/logout' && req.method === 'POST') {
    const token = parseCookies(req).get(COOKIE_NAME)
    if (token) {
      db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256Hex(token))
    }
    sendJson(req, res, 200, { ok: true }, { 'Set-Cookie': buildClearCookie(req) })
    return true
  }

  // 4. 发送 6 位邮箱验证码
  if (pathname === '/api/auth/send-code' && req.method === 'POST') {
    let body
    try {
      body = await readJsonBody(req)
    } catch (err) {
      sendJson(req, res, 400, { code: 400, message: err.message })
      return true
    }

    const email = normalizeEmail(body.email)
    const purpose = String(body.purpose || 'register').trim()
    if (!EMAIL_REGEX.test(email) || email.length > 120) {
      sendJson(req, res, 400, { code: 400, message: '请输入正确的邮箱地址' })
      return true
    }
    if (!['register', 'login', 'reset'].includes(purpose)) {
      sendJson(req, res, 400, { code: 400, message: '无效的验证码用途' })
      return true
    }

    const existingUser = db.prepare('SELECT id FROM users WHERE email = ?').get(email)
    if (purpose === 'register') {
      if (!serverConfig.auth.allowRegister) {
        sendJson(req, res, 403, { code: 403, message: '当前站点暂未开放新用户注册' })
        return true
      }
      if (existingUser) {
        sendJson(req, res, 409, { code: 409, message: '该邮箱已注册，请直接登录或找回密码' })
        return true
      }
    } else if (!existingUser) {
      sendJson(req, res, 404, { code: 404, message: '该邮箱尚未注册，请先完成注册' })
      return true
    }

    if (!mailStatus.configured) {
      sendJson(req, res, 503, {
        code: 503,
        message: '邮件发信服务尚未配置，请在 server/config.json 完善 mail 配置（支持 Resend 或 QQ/SMTP 邮箱）',
      })
      return true
    }

    const now = Date.now()
    const ip = extractClientIp(req, serverConfig.trustProxy)

    // 4.1 60 秒发送冷却（按邮箱 + 用途）
    const lastRow = db
      .prepare(
        `SELECT created_at FROM email_codes
         WHERE email = ? AND purpose = ?
         ORDER BY created_at DESC LIMIT 1`,
      )
      .get(email, purpose)
    if (lastRow && now - Number(lastRow.created_at) < CODE_COOLDOWN_MS) {
      const retryAfterSec = Math.ceil((CODE_COOLDOWN_MS - (now - Number(lastRow.created_at))) / 1000)
      sendJson(req, res, 429, {
        code: 429,
        retryAfterSec,
        message: `发送过于频繁，请 ${retryAfterSec} 秒后再试`,
      })
      return true
    }

    // 4.2 单 IP 24 小时发送次数上限（防刷爆免费额度）
    const dayAgo = now - 24 * 60 * 60 * 1000
    const ipCountRow = db
      .prepare('SELECT COUNT(*) AS cnt FROM email_codes WHERE ip = ? AND created_at > ?')
      .get(ip, dayAgo)
    if (Number(ipCountRow?.cnt || 0) >= serverConfig.mail.dailyIpLimit) {
      sendJson(req, res, 429, {
        code: 429,
        message: '当前网络今日发送验证码次数已达上限，请明天再试',
      })
      return true
    }

    const code = generateCode6()
    const ttlMinutes = serverConfig.auth.codeTtlMinutes

    try {
      await sendVerificationCodeEmail({ to: email, code, purpose, ttlMinutes })
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err)
      console.error(`[Auth Mail Error] ${email} (${purpose}):`, detail)
      sendJson(req, res, 502, {
        code: 502,
        message: `验证码发送失败：${detail}`,
      })
      return true
    }

    // 使旧未消费验证码失效并写入新验证码哈希
    db.prepare(
      'UPDATE email_codes SET consumed_at = ? WHERE email = ? AND purpose = ? AND consumed_at IS NULL',
    ).run(now, email, purpose)
    db.prepare(
      `INSERT INTO email_codes (email, purpose, code_hash, ip, attempts, created_at, expires_at)
       VALUES (?, ?, ?, ?, 0, ?, ?)`,
    ).run(email, purpose, hashEmailCode(email, purpose, code), ip, now, now + ttlMinutes * 60_000)

    sendJson(req, res, 200, {
      ok: true,
      ttlMinutes,
      cooldownSec: Math.floor(CODE_COOLDOWN_MS / 1000),
      devConsole: mailStatus.provider === 'console',
      message:
        mailStatus.provider === 'console'
          ? '验证码已输出至服务端终端（当前为本地 Console 调试模式）'
          : '验证码已发送，请查收邮箱（如未看到请检查垃圾邮件箱）',
    })
    return true
  }

  // 5. 邮箱验证码注册
  if (pathname === '/api/auth/register' && req.method === 'POST') {
    if (!serverConfig.auth.allowRegister) {
      sendJson(req, res, 403, { code: 403, message: '当前站点暂未开放新用户注册' })
      return true
    }

    let body
    try {
      body = await readJsonBody(req)
    } catch (err) {
      sendJson(req, res, 400, { code: 400, message: err.message })
      return true
    }

    const email = normalizeEmail(body.email)
    const password = String(body.password || '')
    const nickname = String(body.nickname || '').trim().slice(0, 32)
    const code = String(body.code || '').trim()

    if (!EMAIL_REGEX.test(email) || email.length > 120) {
      sendJson(req, res, 400, { code: 400, message: '请输入正确的邮箱地址' })
      return true
    }
    if (password.length < 6 || password.length > 128) {
      sendJson(req, res, 400, { code: 400, message: '密码长度需在 6 ~ 128 个字符之间' })
      return true
    }

    const exists = db.prepare('SELECT id FROM users WHERE email = ?').get(email)
    if (exists) {
      sendJson(req, res, 409, { code: 409, message: '该邮箱已注册，请直接登录' })
      return true
    }

    const check = verifyAndConsumeCode(db, email, 'register', code)
    if (!check.ok) {
      sendJson(req, res, 400, { code: 400, message: check.message })
      return true
    }

    const totalUsers = Number(db.prepare('SELECT COUNT(*) AS cnt FROM users').get()?.cnt || 0)
    const isAdmin =
      serverConfig.auth.adminEmails.includes(email) ||
      (serverConfig.auth.adminEmails.length === 0 &&
        serverConfig.auth.firstUserIsAdmin &&
        totalUsers === 0)

    const now = Date.now()
    const passwordHash = await hashPassword(password)
    const displayNick = nickname || email.split('@')[0].slice(0, 32)
    const insertRes = db
      .prepare(
        `INSERT INTO users (email, password_hash, nickname, role, email_verified, created_at, updated_at, last_login_at)
         VALUES (?, ?, ?, ?, 1, ?, ?, ?)`,
      )
      .run(email, passwordHash, displayNick, isAdmin ? 'admin' : 'user', now, now, now)

    const userId = Number(insertRes.lastInsertRowid)
    const userRow = db.prepare('SELECT * FROM users WHERE id = ?').get(userId)
    const session = createSession(db, userId, req)
    const registerIp = extractClientIp(req, serverConfig.trustProxy)

    // 异步触发「新用户注册提醒」（受管理后台开关 onUserRegister 控制，不阻塞注册响应）
    void dispatchAdminNotification({
      prefKey: 'onUserRegister',
      badge: '新用户注册',
      title: `新用户「${displayNick}」已完成注册`,
      summary: '你的轻匣站点有新用户通过邮箱验证加入了账号系统：',
      lines: [
        `用户昵称：${displayNick}`,
        `注册邮箱：${email}`,
        `账号角色：${isAdmin ? '管理员' : '普通用户'}`,
        `注册来源 IP：${registerIp}`,
        `注册时间：${new Date(now).toLocaleString('zh-CN', { hour12: false })}`,
      ],
      kind: 'admin:register',
      excludeEmails: [email],
    })

    sendJson(
      req,
      res,
      201,
      { ok: true, user: formatUser(userRow) },
      { 'Set-Cookie': buildSessionCookie(req, session.token, session.maxAgeSec) },
    )
    return true
  }

  // 6. 登录（支持 邮箱+密码 或 邮箱+验证码 两种方式）
  if (pathname === '/api/auth/login' && req.method === 'POST') {
    let body
    try {
      body = await readJsonBody(req)
    } catch (err) {
      sendJson(req, res, 400, { code: 400, message: err.message })
      return true
    }

    const email = normalizeEmail(body.email)
    const password = String(body.password || '')
    const code = String(body.code || '').trim()

    if (!EMAIL_REGEX.test(email)) {
      sendJson(req, res, 400, { code: 400, message: '请输入正确的邮箱地址' })
      return true
    }

    const userRow = db.prepare('SELECT * FROM users WHERE email = ?').get(email)
    if (!userRow) {
      sendJson(req, res, 401, { code: 401, message: '邮箱或登录凭证不正确' })
      return true
    }

    if (code) {
      const check = verifyAndConsumeCode(db, email, 'login', code)
      if (!check.ok) {
        sendJson(req, res, 401, { code: 401, message: check.message })
        return true
      }
    } else if (password) {
      const valid = await verifyPassword(password, userRow.password_hash)
      if (!valid) {
        sendJson(req, res, 401, { code: 401, message: '邮箱或密码不正确' })
        return true
      }
    } else {
      sendJson(req, res, 400, { code: 400, message: '请输入密码或 6 位邮箱验证码' })
      return true
    }

    const now = Date.now()
    db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(now, userRow.id)
    userRow.last_login_at = now
    const session = createSession(db, Number(userRow.id), req)

    sendJson(
      req,
      res,
      200,
      { ok: true, user: formatUser(userRow) },
      { 'Set-Cookie': buildSessionCookie(req, session.token, session.maxAgeSec) },
    )
    return true
  }

  // 7. 邮箱验证码重置密码
  if (pathname === '/api/auth/reset-password' && req.method === 'POST') {
    let body
    try {
      body = await readJsonBody(req)
    } catch (err) {
      sendJson(req, res, 400, { code: 400, message: err.message })
      return true
    }

    const email = normalizeEmail(body.email)
    const code = String(body.code || '').trim()
    const newPassword = String(body.newPassword || '')

    if (!EMAIL_REGEX.test(email)) {
      sendJson(req, res, 400, { code: 400, message: '请输入正确的邮箱地址' })
      return true
    }
    if (newPassword.length < 6 || newPassword.length > 128) {
      sendJson(req, res, 400, { code: 400, message: '新密码长度需在 6 ~ 128 个字符之间' })
      return true
    }

    const userRow = db.prepare('SELECT * FROM users WHERE email = ?').get(email)
    if (!userRow) {
      sendJson(req, res, 404, { code: 404, message: '该邮箱尚未注册' })
      return true
    }

    const check = verifyAndConsumeCode(db, email, 'reset', code)
    if (!check.ok) {
      sendJson(req, res, 400, { code: 400, message: check.message })
      return true
    }

    const now = Date.now()
    const nextHash = await hashPassword(newPassword)
    db.prepare('UPDATE users SET password_hash = ?, updated_at = ?, last_login_at = ? WHERE id = ?').run(
      nextHash,
      now,
      now,
      userRow.id,
    )
    // 密码重置后吊销该账号所有历史登录设备，并为当前浏览器签发新会话
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userRow.id)
    userRow.last_login_at = now
    const session = createSession(db, Number(userRow.id), req)

    sendJson(
      req,
      res,
      200,
      { ok: true, user: formatUser(userRow), message: '密码已重置并自动登录' },
      { 'Set-Cookie': buildSessionCookie(req, session.token, session.maxAgeSec) },
    )
    return true
  }

  // 8. 修改个人资料（昵称 / 密码）
  if (pathname === '/api/auth/profile' && req.method === 'PATCH') {
    const currentUser = resolveAuthUser(req)
    if (!currentUser) {
      sendJson(req, res, 401, { code: 401, message: '请先登录' })
      return true
    }

    let body
    try {
      body = await readJsonBody(req)
    } catch (err) {
      sendJson(req, res, 400, { code: 400, message: err.message })
      return true
    }

    const now = Date.now()
    let updated = false

    if (typeof body.nickname === 'string') {
      const nick = body.nickname.trim()
      if (!nick || nick.length > 32) {
        sendJson(req, res, 400, { code: 400, message: '昵称长度需在 1 ~ 32 个字符之间' })
        return true
      }
      db.prepare('UPDATE users SET nickname = ?, updated_at = ? WHERE id = ?').run(
        nick,
        now,
        currentUser.id,
      )
      updated = true
    }

    if (body.newPassword !== undefined) {
      const currentPassword = String(body.currentPassword || '')
      const newPassword = String(body.newPassword || '')
      if (newPassword.length < 6 || newPassword.length > 128) {
        sendJson(req, res, 400, { code: 400, message: '新密码长度需在 6 ~ 128 个字符之间' })
        return true
      }
      const userRow = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(currentUser.id)
      const valid = await verifyPassword(currentPassword, userRow?.password_hash)
      if (!valid) {
        sendJson(req, res, 400, { code: 400, message: '当前密码不正确' })
        return true
      }
      const nextHash = await hashPassword(newPassword)
      db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?').run(
        nextHash,
        now,
        currentUser.id,
      )
      // 保留当前会话，踢掉其他设备
      const curToken = parseCookies(req).get(COOKIE_NAME)
      if (curToken) {
        db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').run(
          currentUser.id,
          sha256Hex(curToken),
        )
      }
      updated = true
    }

    if (!updated) {
      sendJson(req, res, 400, { code: 400, message: '未提供需要更新的字段' })
      return true
    }

    const freshRow = db.prepare('SELECT * FROM users WHERE id = ?').get(currentUser.id)
    sendJson(req, res, 200, { ok: true, user: formatUser(freshRow) })
    return true
  }

  // 9. 管理员测试发信接口（验证 Resend / QQ 域名邮箱 SMTP 配置是否畅通）
  if (pathname === '/api/auth/test-email' && req.method === 'POST') {
    const currentUser = resolveAuthUser(req)
    if (!currentUser) {
      sendJson(req, res, 401, { code: 401, message: '请先登录' })
      return true
    }
    if (currentUser.role !== 'admin') {
      sendJson(req, res, 403, { code: 403, message: '仅管理员可使用测试发信功能' })
      return true
    }

    let body = {}
    try {
      body = await readJsonBody(req)
    } catch {
      body = {}
    }

    const targetEmail = normalizeEmail(body.to || currentUser.email)
    if (!EMAIL_REGEX.test(targetEmail)) {
      sendJson(req, res, 400, { code: 400, message: '收件人邮箱格式不正确' })
      return true
    }

    if (!mailStatus.configured) {
      sendJson(req, res, 503, { code: 503, message: '邮件通道尚未配置完成' })
      return true
    }

    try {
      const result = await sendNotificationEmail({
        to: targetEmail,
        badge: '发信通道测试',
        title: '轻匣邮件通知服务配置成功',
        summary: '恭喜！当你看到这封邮件时，说明你的轻匣后端邮件通道已打通，后续「倒数日提醒」「平台预警消息」均可稳定送达。',
        lines: [
          `发信驱动：${mailStatus.provider.toUpperCase()}`,
          `发件地址：${mailStatus.fromEmail || '默认配置'}`,
          `触发时间：${new Date().toLocaleString('zh-CN', { hour12: false })}`,
        ],
        kind: 'test',
        userId: currentUser.id,
      })

      sendJson(req, res, 200, {
        ok: true,
        to: targetEmail,
        provider: result.provider,
        messageId: result.messageId,
        message:
          result.provider === 'console'
            ? '测试邮件已打印到服务端终端（Console 模式）'
            : `测试邮件已投递至 ${targetEmail}`,
      })
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err)
      sendJson(req, res, 502, { code: 502, message: `测试发信失败：${detail}` })
    }
    return true
  }

  return false
}
