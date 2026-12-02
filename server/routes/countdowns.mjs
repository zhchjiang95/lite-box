/**
 * 轻匣（LiteBox）倒数日与重要纪念日 CRUD API 路由模块
 *
 * 复用 SQLite reminders 表（kind = 'countdown'），需登录态鉴权（resolveAuthUser）：
 * - GET    /api/countdowns            获取当前用户的全部倒数日列表
 * - POST   /api/countdowns            新增单条倒数日（支持持续天数、公历/农历、循环与多节点邮件提醒）
 * - POST   /api/countdowns/import     批量同步导入（将未登录前缓存在浏览器的本地倒数日一键上云）
 * - PATCH  /api/countdowns/:id        更新指定倒数日（标题、持续天数、置顶、提醒开关等）
 * - DELETE /api/countdowns/:id        删除指定倒数日
 * - POST   /api/countdowns/:id/test   立即向当前用户邮箱发送一封该倒数日的预览提醒邮件
 */

import { serverConfig } from '../lib/config.mjs'
import {
  formatLocalYmd,
  parseLocalYmd,
  resolveActiveOccurrence,
  sendCountdownReminderMail,
} from '../lib/countdown-scheduler.mjs'
import { getDb } from '../lib/db.mjs'
import { sendJson } from '../lib/http.mjs'
import { getMailStatus } from '../lib/mailer.mjs'
import { resolveAuthUser } from './auth.mjs'

const MAX_BODY_BYTES = 128 * 1024
const MAX_ITEMS_PER_USER = 200
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/
const VALID_MODES = new Set(['countdown', 'anniversary'])
const VALID_CALENDARS = new Set(['solar', 'lunar'])
const VALID_REPEATS = new Set(['none', 'yearly', 'monthly', 'weekly'])
const VALID_CATEGORIES = new Set(['exam', 'birthday', 'holiday', 'work', 'life', 'custom'])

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

/** 校验并规范化前端传入的倒数日数据 */
function sanitizeCountdownInput(body, existing = null) {
  const prevPayload = existing?.payload || {}
  const title =
    body.title !== undefined
      ? String(body.title || '').trim().slice(0, 60)
      : String(existing?.title || '').trim()
  if (!title) throw new Error('请填写倒数日标题')

  const startDate =
    body.startDate !== undefined
      ? String(body.startDate || '').trim()
      : String(prevPayload.startDate || '').trim()
  const parsedStart = parseLocalYmd(startDate)
  if (!parsedStart) throw new Error('开始日期格式必须为 YYYY-MM-DD')

  const mode =
    body.mode !== undefined
      ? VALID_MODES.has(body.mode)
        ? body.mode
        : 'countdown'
      : prevPayload.mode || 'countdown'

  const calendar =
    body.calendar !== undefined
      ? VALID_CALENDARS.has(body.calendar)
        ? body.calendar
        : 'solar'
      : prevPayload.calendar || 'solar'

  const repeatRule =
    body.repeatRule !== undefined
      ? VALID_REPEATS.has(body.repeatRule)
        ? body.repeatRule
        : 'none'
      : existing?.repeatRule || 'none'

  const durationRaw =
    body.durationDays !== undefined ? Number(body.durationDays) : Number(prevPayload.durationDays || 1)
  const durationDays = Number.isFinite(durationRaw)
    ? Math.max(1, Math.min(365, Math.round(durationRaw)))
    : 1

  const showTime =
    body.showTime !== undefined ? Boolean(body.showTime) : Boolean(prevPayload.showTime)

  const startTimeRaw =
    body.startTime !== undefined ? String(body.startTime || '').trim() : String(prevPayload.startTime || '09:00')
  const startTime = /^\d{2}:\d{2}$/.test(startTimeRaw) ? startTimeRaw : '09:00'

  const category =
    body.category !== undefined
      ? VALID_CATEGORIES.has(body.category)
        ? body.category
        : 'custom'
      : prevPayload.category || 'life'

  const color =
    body.color !== undefined
      ? String(body.color || '#6366f1').trim().slice(0, 24)
      : String(prevPayload.color || '#6366f1')

  const icon =
    body.icon !== undefined
      ? String(body.icon || '📅').trim().slice(0, 8)
      : String(prevPayload.icon || '📅')

  const note =
    body.note !== undefined
      ? String(body.note || '').trim().slice(0, 300)
      : String(prevPayload.note || '')

  const pinned = body.pinned !== undefined ? Boolean(body.pinned) : Boolean(prevPayload.pinned)

  const remindEnabled =
    body.remindEnabled !== undefined
      ? Boolean(body.remindEnabled)
      : existing
        ? Boolean(existing.enabled)
        : false

  const remindOffsetsRaw =
    body.remindOffsets !== undefined ? body.remindOffsets : prevPayload.remindOffsets ?? [1, 0]
  const remindOffsets = Array.isArray(remindOffsetsRaw)
    ? [
        ...new Set(
          remindOffsetsRaw
            .map((n) => Math.round(Number(n)))
            .filter((n) => Number.isFinite(n) && n >= 0 && n <= 365),
        ),
      ]
        .sort((a, b) => b - a)
        .slice(0, 8)
    : [1, 0]

  const remindTimeRaw =
    body.remindTime !== undefined
      ? String(body.remindTime || '08:30').trim()
      : String(prevPayload.remindTime || '08:30')
  const remindTime = /^\d{2}:\d{2}$/.test(remindTimeRaw) ? remindTimeRaw : '08:30'

  const remindDuringSpan =
    body.remindDuringSpan !== undefined
      ? Boolean(body.remindDuringSpan)
      : Boolean(prevPayload.remindDuringSpan)

  const remindEmailRaw =
    body.remindEmail !== undefined
      ? String(body.remindEmail || '').trim().toLowerCase()
      : String(prevPayload.remindEmail || '')
  if (remindEmailRaw && !EMAIL_REGEX.test(remindEmailRaw)) {
    throw new Error('自定义提醒邮箱格式不正确')
  }

  let lunar = prevPayload.lunar || null
  if (body.lunar !== undefined) {
    if (body.lunar && typeof body.lunar === 'object') {
      lunar = {
        month: Math.max(1, Math.min(12, Math.round(Number(body.lunar.month) || 1))),
        day: Math.max(1, Math.min(30, Math.round(Number(body.lunar.day) || 1))),
        isLeap: Boolean(body.lunar.isLeap),
        label: String(body.lunar.label || '').trim().slice(0, 24),
      }
    } else {
      lunar = null
    }
  }

  let upcomingSolarDates = Array.isArray(prevPayload.upcomingSolarDates)
    ? prevPayload.upcomingSolarDates
    : []
  if (Array.isArray(body.upcomingSolarDates)) {
    upcomingSolarDates = body.upcomingSolarDates
      .map((s) => String(s || '').trim())
      .filter((s) => /^\d{4}-\d{2}-\d{2}$/.test(s))
      .slice(0, 8)
  }

  return {
    title,
    targetAt: parsedStart.getTime(),
    repeatRule,
    enabled: remindEnabled ? 1 : 0,
    payload: {
      mode,
      calendar,
      startDate,
      startTime,
      showTime,
      durationDays,
      lunar,
      upcomingSolarDates,
      category,
      color,
      icon,
      note,
      pinned,
      remindOffsets,
      remindTime,
      remindDuringSpan,
      remindEmail: remindEmailRaw,
    },
  }
}

/** 将数据库行格式化为前端标准对象 */
function formatCountdownRow(row) {
  let payload = {}
  try {
    payload = JSON.parse(String(row.payload_json || '{}'))
  } catch {
    payload = {}
  }
  return {
    id: String(row.id),
    title: String(row.title),
    mode: payload.mode || 'countdown',
    calendar: payload.calendar || 'solar',
    startDate: String(payload.startDate || formatLocalYmd(new Date(Number(row.target_at)))),
    startTime: String(payload.startTime || '09:00'),
    showTime: Boolean(payload.showTime),
    durationDays: Math.max(1, Number(payload.durationDays || 1)),
    repeatRule: String(row.repeat_rule || 'none'),
    lunar: payload.lunar || null,
    upcomingSolarDates: Array.isArray(payload.upcomingSolarDates) ? payload.upcomingSolarDates : [],
    category: payload.category || 'life',
    color: payload.color || '#6366f1',
    icon: payload.icon || '📅',
    note: payload.note || '',
    pinned: Boolean(payload.pinned),
    remindEnabled: Boolean(row.enabled),
    remindOffsets: Array.isArray(payload.remindOffsets) ? payload.remindOffsets : [1, 0],
    remindTime: String(payload.remindTime || '08:30'),
    remindDuringSpan: Boolean(payload.remindDuringSpan),
    remindEmail: String(payload.remindEmail || ''),
    lastNotifiedAt: row.last_notified_at ? Number(row.last_notified_at) : null,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  }
}

/** 登录态鉴权辅助 */
function requireUser(req, res) {
  const db = getDb()
  if (!serverConfig.auth.enabled || !db) {
    sendJson(req, res, 503, { code: 503, message: '云端数据库未就绪' })
    return null
  }
  const user = resolveAuthUser(req)
  if (!user) {
    sendJson(req, res, 401, { code: 401, message: '请先登录后使用云端倒数日与邮件提醒' })
    return null
  }
  return { db, user }
}

/** 处理所有 /api/countdowns* 路由 */
export async function handleCountdownRoutes(req, res, pathname) {
  if (pathname !== '/api/countdowns' && !pathname.startsWith('/api/countdowns/')) return false

  // 1. 获取当前用户的全部倒数日
  if (pathname === '/api/countdowns' && req.method === 'GET') {
    const ctx = requireUser(req, res)
    if (!ctx) return true
    const { db, user } = ctx
    const rows = db
      .prepare("SELECT * FROM reminders WHERE user_id = ? AND kind = 'countdown' ORDER BY created_at DESC")
      .all(user.id)
    sendJson(req, res, 200, {
      ok: true,
      mailConfigured: getMailStatus().configured,
      items: rows.map(formatCountdownRow),
    })
    return true
  }

  // 2. 新增单条倒数日
  if (pathname === '/api/countdowns' && req.method === 'POST') {
    const ctx = requireUser(req, res)
    if (!ctx) return true
    const { db, user } = ctx

    const cnt = Number(
      db
        .prepare("SELECT COUNT(*) AS c FROM reminders WHERE user_id = ? AND kind = 'countdown'")
        .get(user.id)?.c || 0,
    )
    if (cnt >= MAX_ITEMS_PER_USER) {
      sendJson(req, res, 400, { code: 400, message: `单账号最多保存 ${MAX_ITEMS_PER_USER} 条倒数日` })
      return true
    }

    let body
    try {
      body = await readJsonBody(req)
    } catch (err) {
      sendJson(req, res, 400, { code: 400, message: err.message })
      return true
    }

    let clean
    try {
      clean = sanitizeCountdownInput(body)
    } catch (err) {
      sendJson(req, res, 400, { code: 400, message: err.message })
      return true
    }

    const now = Date.now()
    const ins = db
      .prepare(
        `INSERT INTO reminders
          (user_id, kind, title, target_at, advance_minutes, repeat_rule, channel, payload_json, enabled, created_at, updated_at)
         VALUES (?, 'countdown', ?, ?, 0, ?, 'email', ?, ?, ?, ?)`,
      )
      .run(
        user.id,
        clean.title,
        clean.targetAt,
        clean.repeatRule,
        JSON.stringify(clean.payload),
        clean.enabled,
        now,
        now,
      )
    const row = db.prepare('SELECT * FROM reminders WHERE id = ?').get(Number(ins.lastInsertRowid))
    sendJson(req, res, 201, { ok: true, item: formatCountdownRow(row) })
    return true
  }

  // 3. 批量导入本地倒数日到云端
  if (pathname === '/api/countdowns/import' && req.method === 'POST') {
    const ctx = requireUser(req, res)
    if (!ctx) return true
    const { db, user } = ctx

    let body
    try {
      body = await readJsonBody(req)
    } catch (err) {
      sendJson(req, res, 400, { code: 400, message: err.message })
      return true
    }

    const list = Array.isArray(body.items) ? body.items.slice(0, 50) : []
    if (list.length === 0) {
      sendJson(req, res, 400, { code: 400, message: '没有可导入的倒数日条目' })
      return true
    }

    const existingCount = Number(
      db
        .prepare("SELECT COUNT(*) AS c FROM reminders WHERE user_id = ? AND kind = 'countdown'")
        .get(user.id)?.c || 0,
    )
    const quotaLeft = Math.max(0, MAX_ITEMS_PER_USER - existingCount)
    const now = Date.now()
    const inserted = []

    const stmt = db.prepare(
      `INSERT INTO reminders
        (user_id, kind, title, target_at, advance_minutes, repeat_rule, channel, payload_json, enabled, created_at, updated_at)
       VALUES (?, 'countdown', ?, ?, 0, ?, 'email', ?, ?, ?, ?)`,
    )

    for (const rawItem of list.slice(0, quotaLeft)) {
      try {
        const clean = sanitizeCountdownInput(rawItem)
        const ins = stmt.run(
          user.id,
          clean.title,
          clean.targetAt,
          clean.repeatRule,
          JSON.stringify(clean.payload),
          clean.enabled,
          now,
          now,
        )
        const row = db.prepare('SELECT * FROM reminders WHERE id = ?').get(Number(ins.lastInsertRowid))
        if (row) inserted.push(formatCountdownRow(row))
      } catch {
        // 跳过单条非法数据
      }
    }

    sendJson(req, res, 201, { ok: true, importedCount: inserted.length, items: inserted })
    return true
  }

  // 4. 发送单条倒数日测试提醒邮件
  const testMatch = pathname.match(/^\/api\/countdowns\/(\d+)\/test$/)
  if (testMatch && req.method === 'POST') {
    const ctx = requireUser(req, res)
    if (!ctx) return true
    const { db, user } = ctx
    const id = Number(testMatch[1])

    const row = db
      .prepare("SELECT * FROM reminders WHERE id = ? AND user_id = ? AND kind = 'countdown'")
      .get(id, user.id)
    if (!row) {
      sendJson(req, res, 404, { code: 404, message: '倒数日不存在' })
      return true
    }
    if (!getMailStatus().configured) {
      sendJson(req, res, 503, { code: 503, message: '服务端尚未配置邮件发信通道' })
      return true
    }

    let payload = {}
    try {
      payload = JSON.parse(String(row.payload_json || '{}'))
    } catch {
      payload = {}
    }

    const occ = resolveActiveOccurrence(payload, row.repeat_rule, formatLocalYmd())
    if (!occ) {
      sendJson(req, res, 400, { code: 400, message: '无法解析该倒数日的目标日期' })
      return true
    }

    const toEmail = String(payload.remindEmail || '').trim() || user.email
    try {
      await sendCountdownReminderMail({
        reminderId: id,
        userId: user.id,
        toEmail,
        title: String(row.title),
        payload,
        occ,
        tag: 'test',
        isTest: true,
      })
      sendJson(req, res, 200, { ok: true, to: toEmail, message: `测试提醒邮件已发送至 ${toEmail}` })
    } catch (err) {
      sendJson(req, res, 502, {
        code: 502,
        message: `测试提醒发送失败：${err instanceof Error ? err.message : String(err)}`,
      })
    }
    return true
  }

  // 5. 更新 / 删除单条倒数日
  const idMatch = pathname.match(/^\/api\/countdowns\/(\d+)$/)
  if (idMatch && req.method === 'PATCH') {
    const ctx = requireUser(req, res)
    if (!ctx) return true
    const { db, user } = ctx
    const id = Number(idMatch[1])

    const row = db
      .prepare("SELECT * FROM reminders WHERE id = ? AND user_id = ? AND kind = 'countdown'")
      .get(id, user.id)
    if (!row) {
      sendJson(req, res, 404, { code: 404, message: '倒数日不存在' })
      return true
    }

    let body
    try {
      body = await readJsonBody(req)
    } catch (err) {
      sendJson(req, res, 400, { code: 400, message: err.message })
      return true
    }

    let existingPayload = {}
    try {
      existingPayload = JSON.parse(String(row.payload_json || '{}'))
    } catch {
      existingPayload = {}
    }

    let clean
    try {
      clean = sanitizeCountdownInput(body, {
        title: row.title,
        repeatRule: row.repeat_rule,
        enabled: row.enabled,
        payload: existingPayload,
      })
    } catch (err) {
      sendJson(req, res, 400, { code: 400, message: err.message })
      return true
    }

    db.prepare(
      `UPDATE reminders
       SET title = ?, target_at = ?, repeat_rule = ?, payload_json = ?, enabled = ?, updated_at = ?
       WHERE id = ? AND user_id = ?`,
    ).run(
      clean.title,
      clean.targetAt,
      clean.repeatRule,
      JSON.stringify(clean.payload),
      clean.enabled,
      Date.now(),
      id,
      user.id,
    )

    const fresh = db.prepare('SELECT * FROM reminders WHERE id = ?').get(id)
    sendJson(req, res, 200, { ok: true, item: formatCountdownRow(fresh) })
    return true
  }

  if (idMatch && req.method === 'DELETE') {
    const ctx = requireUser(req, res)
    if (!ctx) return true
    const { db, user } = ctx
    const id = Number(idMatch[1])

    const resDel = db
      .prepare("DELETE FROM reminders WHERE id = ? AND user_id = ? AND kind = 'countdown'")
      .run(id, user.id)
    if (Number(resDel.changes || 0) === 0) {
      sendJson(req, res, 404, { code: 404, message: '倒数日不存在' })
      return true
    }
    sendJson(req, res, 200, { ok: true, id: String(id) })
    return true
  }

  return false
}
