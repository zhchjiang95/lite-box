/**
 * 轻匣（LiteBox）管理员通知开关配置与统一事件派发模块
 *
 * - 将管理员的各类通知偏好持久化于 SQLite app_settings 表（key = 'admin_notify_prefs'）
 * - 为「新用户注册提醒」「平台预警提醒」「倒数日提醒抄送」「邮件发送异常提醒」提供统一开关与收件人解析
 * - 后续新增任何监控/倒数日/预警任务，只需调用 dispatchAdminNotification({ prefKey, ... }) 即可自动受后台开关控制
 */

import { getDb } from './db.mjs'
import { getMailStatus, sendNotificationEmail } from './mailer.mjs'

const SETTINGS_KEY = 'admin_notify_prefs'
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/

export const DEFAULT_ADMIN_NOTIFY_PREFS = {
  /** 自定义通知接收邮箱（支持英文逗号分隔多个；留空则自动发送至所有管理员账号邮箱） */
  notifyEmail: '',
  /** 新用户完成邮箱注册时提醒管理员 */
  onUserRegister: true,
  /** 平台预警规则触发时提醒管理员（供后续监控预警模块复用） */
  onPlatformAlert: true,
  /** 倒数日与日程到期抄送提醒（供后续倒数日模块复用） */
  onCountdownDigest: false,
  /** 邮件发信失败或系统关键异常时记录/提醒 */
  onMailFailure: true,
}

/** 解析并校验以逗号分隔的邮箱列表 */
export function parseEmailList(raw) {
  return String(raw || '')
    .split(/[,，;\s]+/)
    .map((s) => s.trim().toLowerCase())
    .filter((s) => EMAIL_REGEX.test(s))
}

/** 读取管理员通知偏好（自动合并默认值） */
export function getAdminNotifyPrefs() {
  const db = getDb()
  if (!db) return { ...DEFAULT_ADMIN_NOTIFY_PREFS }
  try {
    const row = db.prepare('SELECT value_json FROM app_settings WHERE key = ?').get(SETTINGS_KEY)
    if (!row?.value_json) return { ...DEFAULT_ADMIN_NOTIFY_PREFS }
    const parsed = JSON.parse(String(row.value_json))
    return {
      notifyEmail: typeof parsed.notifyEmail === 'string' ? parsed.notifyEmail.trim() : '',
      onUserRegister:
        typeof parsed.onUserRegister === 'boolean'
          ? parsed.onUserRegister
          : DEFAULT_ADMIN_NOTIFY_PREFS.onUserRegister,
      onPlatformAlert:
        typeof parsed.onPlatformAlert === 'boolean'
          ? parsed.onPlatformAlert
          : DEFAULT_ADMIN_NOTIFY_PREFS.onPlatformAlert,
      onCountdownDigest:
        typeof parsed.onCountdownDigest === 'boolean'
          ? parsed.onCountdownDigest
          : DEFAULT_ADMIN_NOTIFY_PREFS.onCountdownDigest,
      onMailFailure:
        typeof parsed.onMailFailure === 'boolean'
          ? parsed.onMailFailure
          : DEFAULT_ADMIN_NOTIFY_PREFS.onMailFailure,
    }
  } catch {
    return { ...DEFAULT_ADMIN_NOTIFY_PREFS }
  }
}

/** 保存管理员通知偏好（支持局部字段更新） */
export function saveAdminNotifyPrefs(patch = {}) {
  const db = getDb()
  if (!db) throw new Error('SQLite 数据库未就绪')
  const current = getAdminNotifyPrefs()
  const next = { ...current }

  if (typeof patch.notifyEmail === 'string') {
    const raw = patch.notifyEmail.trim()
    if (raw) {
      const tokens = raw.split(/[,，;\s]+/).map((s) => s.trim()).filter(Boolean)
      const invalid = tokens.find((e) => !EMAIL_REGEX.test(e))
      if (invalid) {
        throw new Error(`接收邮箱格式不正确：${invalid}`)
      }
      next.notifyEmail = tokens.map((e) => e.toLowerCase()).join(', ')
    } else {
      next.notifyEmail = ''
    }
  }
  if (typeof patch.onUserRegister === 'boolean') next.onUserRegister = patch.onUserRegister
  if (typeof patch.onPlatformAlert === 'boolean') next.onPlatformAlert = patch.onPlatformAlert
  if (typeof patch.onCountdownDigest === 'boolean') next.onCountdownDigest = patch.onCountdownDigest
  if (typeof patch.onMailFailure === 'boolean') next.onMailFailure = patch.onMailFailure

  db.prepare(
    `INSERT INTO app_settings (key, value_json, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
  ).run(SETTINGS_KEY, JSON.stringify(next), Date.now())

  return next
}

/** 解析当前应接收管理员通知的目标邮箱列表 */
export function resolveAdminRecipients() {
  const prefs = getAdminNotifyPrefs()
  const customList = parseEmailList(prefs.notifyEmail)
  if (customList.length > 0) return customList

  const db = getDb()
  if (!db) return []
  try {
    const rows = db.prepare("SELECT email FROM users WHERE role = 'admin' ORDER BY id ASC").all()
    return rows
      .map((r) => String(r.email || '').trim().toLowerCase())
      .filter((e) => EMAIL_REGEX.test(e))
  } catch {
    return []
  }
}

/**
 * 统一派发管理员事件通知邮件（受对应开关控制，异步不抛出异常以免阻塞业务请求）
 */
export async function dispatchAdminNotification({
  prefKey,
  badge = '系统通知',
  title,
  summary,
  lines = [],
  actionUrl = '',
  actionText = '前往管理后台',
  kind = 'admin:event',
  excludeEmails = [],
}) {
  const prefs = getAdminNotifyPrefs()
  if (prefKey && !prefs[prefKey]) {
    return { skipped: true, reason: `开关 ${prefKey} 已关闭`, sent: 0 }
  }

  const mailStatus = getMailStatus()
  if (!mailStatus.configured) {
    return { skipped: true, reason: '邮件发信通道未配置', sent: 0 }
  }

  const excluded = new Set(excludeEmails.map((e) => String(e || '').trim().toLowerCase()))
  const recipients = resolveAdminRecipients().filter((e) => !excluded.has(e))
  if (recipients.length === 0) {
    return { skipped: true, reason: '未找到可用的管理员收件邮箱', sent: 0 }
  }

  let sent = 0
  for (const to of recipients) {
    try {
      await sendNotificationEmail({
        to,
        badge,
        title,
        summary,
        lines,
        actionUrl,
        actionText,
        kind,
      })
      sent += 1
    } catch (err) {
      console.error(`[AdminNotify] 向 ${to} 发送「${title}」失败:`, err instanceof Error ? err.message : err)
    }
  }
  return { skipped: false, sent, recipients }
}
