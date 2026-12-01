/**
 * 轻匣（LiteBox）管理员后台 API 路由模块
 *
 * 所有接口严格校验登录态与管理员角色（role === 'admin'）：
 * - GET    /api/admin/overview                站点账号、会话与发信概览统计
 * - GET    /api/admin/users                   查看所有注册用户信息（支持 ?q= 搜索昵称/邮箱）
 * - PATCH  /api/admin/users/:id/role          切换指定用户角色（admin / user，禁止降级自己）
 * - POST   /api/admin/users/:id/revoke        强制指定用户所有会话下线
 * - DELETE /api/admin/users/:id               删除指定用户（禁止删除自己）
 * - GET    /api/admin/notifications/settings  读取管理员各类通知开关配置
 * - PATCH  /api/admin/notifications/settings  保存管理员各类通知开关配置
 * - GET    /api/admin/notifications/logs      查看近期邮件/通知投递审计日志
 */

import {
  acknowledgeAlert,
  acknowledgeAllAlerts,
  clearAlerts,
  getAlertConfig,
  getSystemHealthSnapshot,
  listAlertEvents,
  saveAlertConfig,
} from '../lib/alerts.mjs'
import { serverConfig } from '../lib/config.mjs'
import { getDb } from '../lib/db.mjs'
import { sendJson } from '../lib/http.mjs'
import { getMailStatus } from '../lib/mailer.mjs'
import {
  getAdminNotifyPrefs,
  resolveAdminRecipients,
  saveAdminNotifyPrefs,
} from '../lib/notify.mjs'
import { resolveAuthUser } from './auth.mjs'

const MAX_BODY_BYTES = 16 * 1024

/** 读取 JSON 请求体 */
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

/** 校验当前请求是否为已登录的站点管理员 */
function requireAdmin(req, res) {
  const db = getDb()
  if (!serverConfig.auth.enabled || !db) {
    sendJson(req, res, 503, { code: 503, message: '账号系统与 SQLite 数据库未就绪' })
    return null
  }
  const user = resolveAuthUser(req)
  if (!user) {
    sendJson(req, res, 401, { code: 401, message: '请先登录管理员账号' })
    return null
  }
  if (user.role !== 'admin') {
    sendJson(req, res, 403, { code: 403, message: '仅管理员可访问此管理接口' })
    return null
  }
  return { db, admin: user }
}

/** 处理所有 /api/admin/* 管理后台路由（/api/admin/logs/* 由 logger.mjs 处理） */
export async function handleAdminRoutes(req, res, pathname, parsedUrl, { alertMonitor = null } = {}) {
  if (!pathname.startsWith('/api/admin/')) return false
  // 留给访问日志统计与明细模块处理
  if (pathname.startsWith('/api/admin/logs')) return false

  // 1. 概览统计
  if (pathname === '/api/admin/overview' && req.method === 'GET') {
    const ctx = requireAdmin(req, res)
    if (!ctx) return true
    const { db } = ctx

    const now = Date.now()
    const todayStart = new Date()
    todayStart.setHours(0, 0, 0, 0)
    const todayMs = todayStart.getTime()
    const sevenDaysAgo = now - 7 * 86400_000

    const totalUsers = Number(db.prepare('SELECT COUNT(*) AS c FROM users').get()?.c || 0)
    const adminUsers = Number(
      db.prepare("SELECT COUNT(*) AS c FROM users WHERE role = 'admin'").get()?.c || 0,
    )
    const todayNewUsers = Number(
      db.prepare('SELECT COUNT(*) AS c FROM users WHERE created_at >= ?').get(todayMs)?.c || 0,
    )
    const activeSessions = Number(
      db.prepare('SELECT COUNT(*) AS c FROM sessions WHERE expires_at > ?').get(now)?.c || 0,
    )
    const mailSent7d = Number(
      db
        .prepare("SELECT COUNT(*) AS c FROM notification_logs WHERE status = 'sent' AND created_at >= ?")
        .get(sevenDaysAgo)?.c || 0,
    )
    const mailFailed7d = Number(
      db
        .prepare("SELECT COUNT(*) AS c FROM notification_logs WHERE status = 'failed' AND created_at >= ?")
        .get(sevenDaysAgo)?.c || 0,
    )
    const unacknowledgedAlerts = Number(
      db.prepare('SELECT COUNT(*) AS c FROM alert_events WHERE acknowledged = 0').get()?.c || 0,
    )

    sendJson(req, res, 200, {
      ok: true,
      stats: {
        totalUsers,
        adminUsers,
        todayNewUsers,
        activeSessions,
        mailSent7d,
        mailFailed7d,
        unacknowledgedAlerts,
      },
      allowRegister: Boolean(serverConfig.auth.allowRegister),
      mail: getMailStatus(),
      notifyPrefs: getAdminNotifyPrefs(),
      resolvedRecipients: resolveAdminRecipients(),
    })
    return true
  }

  // 2. 用户列表（含注册时间、最近登录时间、活跃会话数与发信数）
  if (pathname === '/api/admin/users' && req.method === 'GET') {
    const ctx = requireAdmin(req, res)
    if (!ctx) return true
    const { db } = ctx

    const q = String(parsedUrl.searchParams.get('q') || '').trim().toLowerCase()
    const now = Date.now()
    const rows = q
      ? db
          .prepare(
            `SELECT u.id, u.email, u.nickname, u.role, u.email_verified,
                    u.created_at, u.updated_at, u.last_login_at,
                    (SELECT COUNT(*) FROM sessions s WHERE s.user_id = u.id AND s.expires_at > ?) AS active_sessions,
                    (SELECT COUNT(*) FROM notification_logs n WHERE LOWER(n.recipient) = LOWER(u.email)) AS mail_count
             FROM users u
             WHERE LOWER(u.email) LIKE ? OR LOWER(u.nickname) LIKE ?
             ORDER BY u.created_at DESC
             LIMIT 200`,
          )
          .all(now, `%${q}%`, `%${q}%`)
      : db
          .prepare(
            `SELECT u.id, u.email, u.nickname, u.role, u.email_verified,
                    u.created_at, u.updated_at, u.last_login_at,
                    (SELECT COUNT(*) FROM sessions s WHERE s.user_id = u.id AND s.expires_at > ?) AS active_sessions,
                    (SELECT COUNT(*) FROM notification_logs n WHERE LOWER(n.recipient) = LOWER(u.email)) AS mail_count
             FROM users u
             ORDER BY u.created_at DESC
             LIMIT 200`,
          )
          .all(now)

    const users = rows.map((r) => ({
      id: Number(r.id),
      email: String(r.email),
      nickname: String(r.nickname || '').trim() || String(r.email).split('@')[0],
      role: String(r.role || 'user'),
      emailVerified: Boolean(r.email_verified),
      createdAt: Number(r.created_at),
      updatedAt: Number(r.updated_at),
      lastLoginAt: r.last_login_at ? Number(r.last_login_at) : null,
      activeSessions: Number(r.active_sessions || 0),
      mailCount: Number(r.mail_count || 0),
    }))

    sendJson(req, res, 200, { ok: true, total: users.length, users })
    return true
  }

  // 3. 修改指定用户角色
  const roleMatch = pathname.match(/^\/api\/admin\/users\/(\d+)\/role$/)
  if (roleMatch && req.method === 'PATCH') {
    const ctx = requireAdmin(req, res)
    if (!ctx) return true
    const { db, admin } = ctx
    const targetId = Number(roleMatch[1])

    if (targetId === admin.id) {
      sendJson(req, res, 400, { code: 400, message: '不能修改自己的管理员角色，以防系统失去管理员' })
      return true
    }

    let body
    try {
      body = await readJsonBody(req)
    } catch (err) {
      sendJson(req, res, 400, { code: 400, message: err.message })
      return true
    }

    const role = String(body.role || '').trim()
    if (!['admin', 'user'].includes(role)) {
      sendJson(req, res, 400, { code: 400, message: '角色仅支持 admin 或 user' })
      return true
    }

    const exists = db.prepare('SELECT id FROM users WHERE id = ?').get(targetId)
    if (!exists) {
      sendJson(req, res, 404, { code: 404, message: '目标用户不存在' })
      return true
    }

    db.prepare('UPDATE users SET role = ?, updated_at = ? WHERE id = ?').run(
      role,
      Date.now(),
      targetId,
    )
    sendJson(req, res, 200, { ok: true, id: targetId, role })
    return true
  }

  // 4. 强制指定用户所有会话下线
  const revokeMatch = pathname.match(/^\/api\/admin\/users\/(\d+)\/revoke$/)
  if (revokeMatch && req.method === 'POST') {
    const ctx = requireAdmin(req, res)
    if (!ctx) return true
    const { db, admin } = ctx
    const targetId = Number(revokeMatch[1])

    if (targetId === admin.id) {
      sendJson(req, res, 400, { code: 400, message: '如需退出当前账号，请直接使用退出登录按钮' })
      return true
    }

    const resDel = db.prepare('DELETE FROM sessions WHERE user_id = ?').run(targetId)
    sendJson(req, res, 200, {
      ok: true,
      id: targetId,
      revokedSessions: Number(resDel.changes || 0),
    })
    return true
  }

  // 5. 删除指定用户账号
  const userMatch = pathname.match(/^\/api\/admin\/users\/(\d+)$/)
  if (userMatch && req.method === 'DELETE') {
    const ctx = requireAdmin(req, res)
    if (!ctx) return true
    const { db, admin } = ctx
    const targetId = Number(userMatch[1])

    if (targetId === admin.id) {
      sendJson(req, res, 400, { code: 400, message: '不能删除当前登录的管理员账号' })
      return true
    }

    const resDel = db.prepare('DELETE FROM users WHERE id = ?').run(targetId)
    if (Number(resDel.changes || 0) === 0) {
      sendJson(req, res, 404, { code: 404, message: '目标用户不存在' })
      return true
    }
    sendJson(req, res, 200, { ok: true, id: targetId })
    return true
  }

  // 6. 读取管理员通知开关配置
  if (pathname === '/api/admin/notifications/settings' && req.method === 'GET') {
    const ctx = requireAdmin(req, res)
    if (!ctx) return true
    sendJson(req, res, 200, {
      ok: true,
      settings: getAdminNotifyPrefs(),
      resolvedRecipients: resolveAdminRecipients(),
      mail: getMailStatus(),
    })
    return true
  }

  // 7. 保存管理员通知开关配置
  if (pathname === '/api/admin/notifications/settings' && req.method === 'PATCH') {
    const ctx = requireAdmin(req, res)
    if (!ctx) return true

    let body
    try {
      body = await readJsonBody(req)
    } catch (err) {
      sendJson(req, res, 400, { code: 400, message: err.message })
      return true
    }

    try {
      const updated = saveAdminNotifyPrefs(body)
      sendJson(req, res, 200, {
        ok: true,
        settings: updated,
        resolvedRecipients: resolveAdminRecipients(),
      })
    } catch (err) {
      sendJson(req, res, 400, {
        code: 400,
        message: err instanceof Error ? err.message : '保存通知开关失败',
      })
    }
    return true
  }

  // 8. 查询近期邮件与通知投递日志
  if (pathname === '/api/admin/notifications/logs' && req.method === 'GET') {
    const ctx = requireAdmin(req, res)
    if (!ctx) return true
    const { db } = ctx

    const limit = Math.max(1, Math.min(100, Number(parsedUrl.searchParams.get('limit')) || 50))
    const rows = db
      .prepare(
        `SELECT id, user_id, recipient, kind, subject, provider, status, provider_msg_id, error_message, created_at
         FROM notification_logs
         ORDER BY created_at DESC
         LIMIT ?`,
      )
      .all(limit)

    const logs = rows.map((r) => ({
      id: Number(r.id),
      userId: r.user_id ? Number(r.user_id) : null,
      recipient: String(r.recipient),
      kind: String(r.kind),
      subject: String(r.subject),
      provider: String(r.provider),
      status: String(r.status),
      providerMsgId: String(r.provider_msg_id || ''),
      errorMessage: String(r.error_message || ''),
      createdAt: Number(r.created_at),
    }))

    sendJson(req, res, 200, { ok: true, logs })
    return true
  }

  // 9. 平台预警概览（规则配置 + 实时系统健康快照 + 告警事件列表）
  if (pathname === '/api/admin/alerts/overview' && req.method === 'GET') {
    const ctx = requireAdmin(req, res)
    if (!ctx) return true
    const limit = Math.max(1, Math.min(200, Number(parsedUrl.searchParams.get('limit')) || 60))
    const { events, unacknowledgedCount, stats24h } = listAlertEvents(limit)
    sendJson(req, res, 200, {
      ok: true,
      config: getAlertConfig(),
      notifyPrefs: getAdminNotifyPrefs(),
      health: getSystemHealthSnapshot(),
      unacknowledgedCount,
      stats24h,
      events,
    })
    return true
  }

  // 10. 更新平台预警规则与阈值配置
  if (pathname === '/api/admin/alerts/config' && req.method === 'PATCH') {
    const ctx = requireAdmin(req, res)
    if (!ctx) return true
    let body
    try {
      body = await readJsonBody(req)
    } catch (err) {
      sendJson(req, res, 400, { code: 400, message: err.message })
      return true
    }
    try {
      const config = saveAlertConfig(body)
      sendJson(req, res, 200, { ok: true, config })
    } catch (err) {
      sendJson(req, res, 400, { code: 400, message: err instanceof Error ? err.message : '保存失败' })
    }
    return true
  }

  // 11. 管理员手动触发一条演练测试预警
  if (pathname === '/api/admin/alerts/test' && req.method === 'POST') {
    const ctx = requireAdmin(req, res)
    if (!ctx) return true
    if (!alertMonitor) {
      sendJson(req, res, 503, { code: 503, message: '平台预警监控实例未就绪' })
      return true
    }
    const result = await alertMonitor.triggerTestAlert(ctx.admin)
    sendJson(req, res, 200, {
      ok: true,
      alertId: result?.id || null,
      notified: Boolean(result?.notified),
      message: result?.notified
        ? '演练预警已记录并发送告警邮件'
        : '演练预警已记录（邮件未发送：请检查「平台预警提醒」开关与发信配置）',
    })
    return true
  }

  // 12. 标记单条告警已处理
  const ackMatch = pathname.match(/^\/api\/admin\/alerts\/(\d+)\/ack$/)
  if (ackMatch && req.method === 'POST') {
    const ctx = requireAdmin(req, res)
    if (!ctx) return true
    const updated = acknowledgeAlert(Number(ackMatch[1]))
    sendJson(req, res, 200, { ok: true, updated })
    return true
  }

  // 13. 全部标记为已处理
  if (pathname === '/api/admin/alerts/ack-all' && req.method === 'POST') {
    const ctx = requireAdmin(req, res)
    if (!ctx) return true
    const count = acknowledgeAllAlerts()
    sendJson(req, res, 200, { ok: true, count })
    return true
  }

  // 14. 清理历史告警（默认清理已处理，?all=1 清理全部）
  if (pathname === '/api/admin/alerts/clear' && req.method === 'DELETE') {
    const ctx = requireAdmin(req, res)
    if (!ctx) return true
    const clearAll = parsedUrl.searchParams.get('all') === '1'
    const deleted = clearAlerts(clearAll)
    sendJson(req, res, 200, { ok: true, deleted })
    return true
  }

  return false
}
