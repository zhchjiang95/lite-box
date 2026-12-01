/**
 * 轻匣（LiteBox）SQLite 持久化底座（基于 Node.js 原生内置 node:sqlite，零第三方依赖）
 *
 * 特性：
 * - 单文件存储（默认 server/data/litebox.db），开启 WAL 模式与外键约束
 * - 自动执行幂等建表与版本迁移，覆盖：
 *   1) users              用户账号（邮箱唯一、scrypt 密码哈希、角色 admin/user）
 *   2) sessions           登录会话（仅存 Cookie 令牌的 SHA-256 哈希，支持多端登出）
 *   3) email_codes        邮箱 6 位验证码（防暴力尝试与过期清理）
 *   4) reminders          为后续「倒数日 / 平台预警」预留的定时任务表
 *   5) notification_logs  邮件/通知发送审计日志（幂等去重，防重启重发）
 * - 若运行在不含 node:sqlite 的旧版 Node 上，自动优雅降级而不影响其他静态/API 服务
 */

import fs from 'node:fs'
import path from 'node:path'

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  nickname TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT 'user',
  email_verified INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  last_login_at INTEGER
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  ip TEXT NOT NULL DEFAULT '',
  user_agent TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS email_codes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL COLLATE NOCASE,
  purpose TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  ip TEXT NOT NULL DEFAULT '',
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_email_codes_lookup ON email_codes(email, purpose, created_at);
CREATE INDEX IF NOT EXISTS idx_email_codes_ip_time ON email_codes(ip, created_at);

CREATE TABLE IF NOT EXISTS reminders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  kind TEXT NOT NULL DEFAULT 'countdown',
  title TEXT NOT NULL,
  target_at INTEGER NOT NULL,
  advance_minutes INTEGER NOT NULL DEFAULT 0,
  repeat_rule TEXT NOT NULL DEFAULT 'none',
  channel TEXT NOT NULL DEFAULT 'email',
  payload_json TEXT NOT NULL DEFAULT '{}',
  enabled INTEGER NOT NULL DEFAULT 1,
  last_notified_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_reminders_user ON reminders(user_id);
CREATE INDEX IF NOT EXISTS idx_reminders_due ON reminders(enabled, target_at);

CREATE TABLE IF NOT EXISTS notification_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER,
  recipient TEXT NOT NULL,
  kind TEXT NOT NULL,
  subject TEXT NOT NULL,
  provider TEXT NOT NULL,
  status TEXT NOT NULL,
  provider_msg_id TEXT NOT NULL DEFAULT '',
  error_message TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_notification_logs_created ON notification_logs(created_at);

CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS alert_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  rule_key TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'warning',
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  details_json TEXT NOT NULL DEFAULT '{}',
  source_ip TEXT NOT NULL DEFAULT '',
  user_email TEXT NOT NULL DEFAULT '',
  notified INTEGER NOT NULL DEFAULT 0,
  acknowledged INTEGER NOT NULL DEFAULT 0,
  acknowledged_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_alert_events_created ON alert_events(created_at);
CREATE INDEX IF NOT EXISTS idx_alert_events_rule ON alert_events(rule_key, created_at);
`

let dbInstance = null
let dbInitError = null
let dbFilePath = ''

/** 初始化并打开 SQLite 数据库（幂等调用） */
export async function initDatabase(targetPath) {
  if (dbInstance) return { ok: true, db: dbInstance, path: dbFilePath }
  dbFilePath = path.resolve(targetPath)

  try {
    const sqlite = await import('node:sqlite')
    const DatabaseSync = sqlite.DatabaseSync
    if (!DatabaseSync) {
      throw new Error('当前 Node.js 版本未提供 DatabaseSync（需 Node.js ≥ 22.5）')
    }

    fs.mkdirSync(path.dirname(dbFilePath), { recursive: true })
    const db = new DatabaseSync(dbFilePath)
    db.exec('PRAGMA journal_mode = WAL;')
    db.exec('PRAGMA foreign_keys = ON;')
    db.exec('PRAGMA busy_timeout = 5000;')
    db.exec(SCHEMA_SQL)

    // 启动时顺手清理已过期的会话与 7 天前的旧验证码
    const now = Date.now()
    db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(now)
    db.prepare('DELETE FROM email_codes WHERE expires_at < ?').run(now - 7 * 86400_000)

    dbInstance = db
    dbInitError = null
    return { ok: true, db, path: dbFilePath }
  } catch (err) {
    dbInitError = err instanceof Error ? err.message : String(err)
    console.warn(`⚠️  SQLite 初始化失败（账号系统将降级禁用）：${dbInitError}`)
    return { ok: false, db: null, error: dbInitError, path: dbFilePath }
  }
}

/** 获取已初始化的数据库连接 */
export function getDb() {
  return dbInstance
}

/** 获取数据库摘要（供 /healthz 与启动横幅使用） */
export function getDbSummary() {
  if (!dbInstance) {
    return { ready: false, path: dbFilePath, error: dbInitError || '未初始化', usersCount: 0 }
  }
  try {
    const row = dbInstance.prepare('SELECT COUNT(*) AS cnt FROM users').get()
    return {
      ready: true,
      path: dbFilePath,
      usersCount: Number(row?.cnt || 0),
    }
  } catch (err) {
    return { ready: false, path: dbFilePath, error: err instanceof Error ? err.message : String(err), usersCount: 0 }
  }
}

/** 优雅关闭 SQLite */
export function closeDatabase() {
  if (!dbInstance) return
  try {
    dbInstance.close()
  } catch {
    // 忽略关闭异常
  }
  dbInstance = null
}
