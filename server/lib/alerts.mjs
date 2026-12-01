/**
 * 轻匣（LiteBox）本平台安全与运行预警引擎（零第三方依赖）
 *
 * 监测维度：
 * 1. error_5xx        服务端 5xx 错误激增（滑动窗口计数）
 * 2. auth_bruteforce  单 IP 鉴权失败 / 爆破 / 频控触发（401 / 403 / 429）
 * 3. ip_spike         单 IP 短时间异常高频刷接口
 * 4. high_memory      宿主机内存使用率超阈值（定时巡检）
 * 5. low_disk         数据盘剩余磁盘空间低于阈值（原生 fs.statfsSync，兼容 Win10/macOS/Linux）
 * 6. server_startup   服务启动/重启通知（可选，默认关闭以免开发期干扰）
 *
 * 告警持久化至 SQLite alert_events 表，内置按规则+目标维度的冷却去重（防邮件轰炸），
 * 并自动联动管理员「平台预警提醒」总开关（onPlatformAlert）发送邮件。
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { serverConfig } from './config.mjs'
import { getDb } from './db.mjs'
import { dispatchAdminNotification } from './notify.mjs'

const SETTINGS_KEY = 'platform_alert_config'

export const DEFAULT_ALERT_CONFIG = {
  enabled: true,
  /** 同类告警静默冷却分钟数（防止持续异常造成邮件轰炸） */
  cooldownMinutes: 15,
  // 1. 服务端 5xx 报错激增
  error5xxEnabled: true,
  error5xxWindowMinutes: 5,
  error5xxThreshold: 5,
  // 2. 单 IP 鉴权/频控失败（401 / 403 / 429）
  authBruteforceEnabled: true,
  authBruteforceWindowMinutes: 5,
  authBruteforceThreshold: 10,
  // 3. 单 IP 高频突发流量
  ipSpikeEnabled: true,
  ipSpikeWindowMinutes: 1,
  ipSpikeThreshold: 120,
  // 4. 宿主机内存占用预警（百分比）
  highMemoryEnabled: true,
  highMemoryPercent: 90,
  // 5. 数据盘剩余空间预警（MB）
  lowDiskEnabled: true,
  lowDiskFreeMb: 2048,
  // 6. 服务启动/异常重启通知
  serverStartupEnabled: false,
}

const clampInt = (v, min, max, fallback) => {
  const n = Math.round(Number(v))
  if (!Number.isFinite(n)) return fallback
  return Math.max(min, Math.min(max, n))
}

/** 读取平台预警配置（自动补全默认值） */
export function getAlertConfig() {
  const db = getDb()
  if (!db) return { ...DEFAULT_ALERT_CONFIG }
  try {
    const row = db.prepare('SELECT value_json FROM app_settings WHERE key = ?').get(SETTINGS_KEY)
    if (!row?.value_json) return { ...DEFAULT_ALERT_CONFIG }
    const p = JSON.parse(String(row.value_json))
    return {
      enabled: typeof p.enabled === 'boolean' ? p.enabled : DEFAULT_ALERT_CONFIG.enabled,
      cooldownMinutes: clampInt(p.cooldownMinutes, 1, 1440, DEFAULT_ALERT_CONFIG.cooldownMinutes),
      error5xxEnabled:
        typeof p.error5xxEnabled === 'boolean' ? p.error5xxEnabled : DEFAULT_ALERT_CONFIG.error5xxEnabled,
      error5xxWindowMinutes: clampInt(
        p.error5xxWindowMinutes,
        1,
        60,
        DEFAULT_ALERT_CONFIG.error5xxWindowMinutes,
      ),
      error5xxThreshold: clampInt(p.error5xxThreshold, 1, 500, DEFAULT_ALERT_CONFIG.error5xxThreshold),
      authBruteforceEnabled:
        typeof p.authBruteforceEnabled === 'boolean'
          ? p.authBruteforceEnabled
          : DEFAULT_ALERT_CONFIG.authBruteforceEnabled,
      authBruteforceWindowMinutes: clampInt(
        p.authBruteforceWindowMinutes,
        1,
        60,
        DEFAULT_ALERT_CONFIG.authBruteforceWindowMinutes,
      ),
      authBruteforceThreshold: clampInt(
        p.authBruteforceThreshold,
        2,
        500,
        DEFAULT_ALERT_CONFIG.authBruteforceThreshold,
      ),
      ipSpikeEnabled:
        typeof p.ipSpikeEnabled === 'boolean' ? p.ipSpikeEnabled : DEFAULT_ALERT_CONFIG.ipSpikeEnabled,
      ipSpikeWindowMinutes: clampInt(
        p.ipSpikeWindowMinutes,
        1,
        30,
        DEFAULT_ALERT_CONFIG.ipSpikeWindowMinutes,
      ),
      ipSpikeThreshold: clampInt(p.ipSpikeThreshold, 10, 5000, DEFAULT_ALERT_CONFIG.ipSpikeThreshold),
      highMemoryEnabled:
        typeof p.highMemoryEnabled === 'boolean'
          ? p.highMemoryEnabled
          : DEFAULT_ALERT_CONFIG.highMemoryEnabled,
      highMemoryPercent: clampInt(p.highMemoryPercent, 50, 99, DEFAULT_ALERT_CONFIG.highMemoryPercent),
      lowDiskEnabled:
        typeof p.lowDiskEnabled === 'boolean' ? p.lowDiskEnabled : DEFAULT_ALERT_CONFIG.lowDiskEnabled,
      lowDiskFreeMb: clampInt(p.lowDiskFreeMb, 128, 1024 * 1024, DEFAULT_ALERT_CONFIG.lowDiskFreeMb),
      serverStartupEnabled:
        typeof p.serverStartupEnabled === 'boolean'
          ? p.serverStartupEnabled
          : DEFAULT_ALERT_CONFIG.serverStartupEnabled,
    }
  } catch {
    return { ...DEFAULT_ALERT_CONFIG }
  }
}

/** 更新并持久化平台预警配置 */
export function saveAlertConfig(patch = {}) {
  const db = getDb()
  if (!db) throw new Error('SQLite 数据库未就绪')
  const cur = getAlertConfig()
  const next = {
    enabled: typeof patch.enabled === 'boolean' ? patch.enabled : cur.enabled,
    cooldownMinutes:
      patch.cooldownMinutes !== undefined
        ? clampInt(patch.cooldownMinutes, 1, 1440, cur.cooldownMinutes)
        : cur.cooldownMinutes,
    error5xxEnabled:
      typeof patch.error5xxEnabled === 'boolean' ? patch.error5xxEnabled : cur.error5xxEnabled,
    error5xxWindowMinutes:
      patch.error5xxWindowMinutes !== undefined
        ? clampInt(patch.error5xxWindowMinutes, 1, 60, cur.error5xxWindowMinutes)
        : cur.error5xxWindowMinutes,
    error5xxThreshold:
      patch.error5xxThreshold !== undefined
        ? clampInt(patch.error5xxThreshold, 1, 500, cur.error5xxThreshold)
        : cur.error5xxThreshold,
    authBruteforceEnabled:
      typeof patch.authBruteforceEnabled === 'boolean'
        ? patch.authBruteforceEnabled
        : cur.authBruteforceEnabled,
    authBruteforceWindowMinutes:
      patch.authBruteforceWindowMinutes !== undefined
        ? clampInt(patch.authBruteforceWindowMinutes, 1, 60, cur.authBruteforceWindowMinutes)
        : cur.authBruteforceWindowMinutes,
    authBruteforceThreshold:
      patch.authBruteforceThreshold !== undefined
        ? clampInt(patch.authBruteforceThreshold, 2, 500, cur.authBruteforceThreshold)
        : cur.authBruteforceThreshold,
    ipSpikeEnabled:
      typeof patch.ipSpikeEnabled === 'boolean' ? patch.ipSpikeEnabled : cur.ipSpikeEnabled,
    ipSpikeWindowMinutes:
      patch.ipSpikeWindowMinutes !== undefined
        ? clampInt(patch.ipSpikeWindowMinutes, 1, 30, cur.ipSpikeWindowMinutes)
        : cur.ipSpikeWindowMinutes,
    ipSpikeThreshold:
      patch.ipSpikeThreshold !== undefined
        ? clampInt(patch.ipSpikeThreshold, 10, 5000, cur.ipSpikeThreshold)
        : cur.ipSpikeThreshold,
    highMemoryEnabled:
      typeof patch.highMemoryEnabled === 'boolean' ? patch.highMemoryEnabled : cur.highMemoryEnabled,
    highMemoryPercent:
      patch.highMemoryPercent !== undefined
        ? clampInt(patch.highMemoryPercent, 50, 99, cur.highMemoryPercent)
        : cur.highMemoryPercent,
    lowDiskEnabled:
      typeof patch.lowDiskEnabled === 'boolean' ? patch.lowDiskEnabled : cur.lowDiskEnabled,
    lowDiskFreeMb:
      patch.lowDiskFreeMb !== undefined
        ? clampInt(patch.lowDiskFreeMb, 128, 1024 * 1024, cur.lowDiskFreeMb)
        : cur.lowDiskFreeMb,
    serverStartupEnabled:
      typeof patch.serverStartupEnabled === 'boolean'
        ? patch.serverStartupEnabled
        : cur.serverStartupEnabled,
  }

  db.prepare(
    `INSERT INTO app_settings (key, value_json, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
  ).run(SETTINGS_KEY, JSON.stringify(next), Date.now())

  return next
}

/** 采集当前宿主机内存、磁盘与进程实时健康快照（兼容 Win10 / macOS / Linux） */
export function getSystemHealthSnapshot() {
  const totalMem = os.totalmem()
  const freeMem = os.freemem()
  const usedMem = Math.max(0, totalMem - freeMem)
  const memPercent = totalMem > 0 ? Math.round((usedMem / totalMem) * 1000) / 10 : 0
  const procMem = process.memoryUsage()

  // 检测数据库所在目录的磁盘可用空间
  const checkPath = fs.existsSync(serverConfig.db.path)
    ? serverConfig.db.path
    : fs.existsSync(path.dirname(serverConfig.db.path))
      ? path.dirname(serverConfig.db.path)
      : process.cwd()

  let disk = null
  try {
    if (typeof fs.statfsSync === 'function') {
      const st = fs.statfsSync(checkPath)
      const bsize = Number(st.bsize || 0)
      const totalBytes = Number(st.blocks || 0) * bsize
      const freeBytes = Number(st.bavail || st.bfree || 0) * bsize
      const usedBytes = Math.max(0, totalBytes - freeBytes)
      const usedPercent = totalBytes > 0 ? Math.round((usedBytes / totalBytes) * 1000) / 10 : 0
      disk = {
        path: checkPath,
        totalBytes,
        freeBytes,
        usedBytes,
        freeMb: Math.round(freeBytes / (1024 * 1024)),
        usedPercent,
      }
    }
  } catch {
    disk = null
  }

  return {
    hostname: os.hostname(),
    platform: `${os.platform()} ${os.release()}`,
    nodeVersion: process.version,
    cpuCores: os.cpus().length,
    uptimeSec: Math.floor(process.uptime()),
    memory: {
      totalBytes: totalMem,
      usedBytes: usedMem,
      freeBytes: freeMem,
      usedPercent: memPercent,
      processRssBytes: procMem.rss,
    },
    disk,
    sampledAt: Date.now(),
  }
}

/** 格式化单条告警记录 */
function formatAlertRow(r) {
  let details = {}
  try {
    details = JSON.parse(String(r.details_json || '{}'))
  } catch {
    details = {}
  }
  return {
    id: Number(r.id),
    ruleKey: String(r.rule_key),
    severity: String(r.severity || 'warning'),
    title: String(r.title),
    summary: String(r.summary),
    details,
    sourceIp: String(r.source_ip || ''),
    userEmail: String(r.user_email || ''),
    notified: Boolean(r.notified),
    acknowledged: Boolean(r.acknowledged),
    acknowledgedAt: r.acknowledged_at ? Number(r.acknowledged_at) : null,
    createdAt: Number(r.created_at),
  }
}

/** 查询近期告警事件与未处理统计 */
export function listAlertEvents(limit = 50) {
  const db = getDb()
  if (!db) {
    return {
      events: [],
      unacknowledgedCount: 0,
      stats24h: { total: 0, critical: 0, warning: 0, info: 0 },
    }
  }

  const safeLimit = Math.max(1, Math.min(200, Number(limit) || 50))
  const rows = db
    .prepare('SELECT * FROM alert_events ORDER BY created_at DESC LIMIT ?')
    .all(safeLimit)
  const unack = Number(
    db.prepare('SELECT COUNT(*) AS c FROM alert_events WHERE acknowledged = 0').get()?.c || 0,
  )
  const since24h = Date.now() - 24 * 3600_000
  const aggRows = db
    .prepare(
      'SELECT severity, COUNT(*) AS c FROM alert_events WHERE created_at >= ? GROUP BY severity',
    )
    .all(since24h)

  const stats24h = { total: 0, critical: 0, warning: 0, info: 0 }
  for (const row of aggRows) {
    const c = Number(row.c || 0)
    stats24h.total += c
    if (row.severity === 'critical') stats24h.critical += c
    else if (row.severity === 'warning') stats24h.warning += c
    else stats24h.info += c
  }

  return {
    events: rows.map(formatAlertRow),
    unacknowledgedCount: unack,
    stats24h,
  }
}

/** 标记单条告警为已处理 */
export function acknowledgeAlert(id) {
  const db = getDb()
  if (!db) return false
  const res = db
    .prepare('UPDATE alert_events SET acknowledged = 1, acknowledged_at = ? WHERE id = ?')
    .run(Date.now(), Number(id))
  return Number(res.changes || 0) > 0
}

/** 全部标记为已处理 */
export function acknowledgeAllAlerts() {
  const db = getDb()
  if (!db) return 0
  const res = db
    .prepare('UPDATE alert_events SET acknowledged = 1, acknowledged_at = ? WHERE acknowledged = 0')
    .run(Date.now())
  return Number(res.changes || 0)
}

/** 清理告警记录（默认仅清理已处理的；clearAll=true 清空全部） */
export function clearAlerts(clearAll = false) {
  const db = getDb()
  if (!db) return 0
  const res = clearAll
    ? db.prepare('DELETE FROM alert_events').run()
    : db.prepare('DELETE FROM alert_events WHERE acknowledged = 1').run()
  return Number(res.changes || 0)
}

/** 创建平台预警监控实例 */
export function createAlertMonitor() {
  const cooldownMap = new Map() // dedupeKey -> lastTriggeredAt
  const error5xxWindow = [] // { ts, path, status, ip, userEmail }
  const authFailByIp = new Map() // ip -> { ts, path, status, userEmail }[]
  const reqCountByIp = new Map() // ip -> { ts, path, userEmail }[]

  /** 裁剪过期窗口数据 */
  const pruneArray = (arr, cutoff) => {
    let idx = 0
    while (idx < arr.length && arr[idx].ts < cutoff) idx++
    if (idx > 0) arr.splice(0, idx)
  }

  /** 检查是否在静默冷却期内 */
  const inCooldown = (dedupeKey, cooldownMinutes) => {
    const last = cooldownMap.get(dedupeKey)
    if (!last) return false
    return Date.now() - last < cooldownMinutes * 60_000
  }

  /** 落库并按管理员开关异步派发邮件告警 */
  async function emitAlert({
    ruleKey,
    dedupeKey,
    severity = 'warning',
    title,
    summary,
    lines = [],
    details = {},
    sourceIp = '',
    userEmail = '',
    bypassCooldown = false,
  }) {
    const db = getDb()
    if (!db) return null

    const cfg = getAlertConfig()
    const key = dedupeKey || ruleKey
    if (!bypassCooldown && inCooldown(key, cfg.cooldownMinutes)) {
      return null
    }
    cooldownMap.set(key, Date.now())

    const now = Date.now()
    const insertRes = db
      .prepare(
        `INSERT INTO alert_events
          (rule_key, severity, title, summary, details_json, source_ip, user_email, notified, acknowledged, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, ?)`,
      )
      .run(
        ruleKey,
        severity,
        title,
        summary,
        JSON.stringify(details || {}),
        String(sourceIp || ''),
        String(userEmail || ''),
        now,
      )

    const alertId = Number(insertRes.lastInsertRowid)
    const sevLabel =
      severity === 'critical' ? '严重预警' : severity === 'warning' ? '平台预警' : '运行通知'

    // 联动管理员「平台预警提醒」开关（onPlatformAlert）
    try {
      const dispatchRes = await dispatchAdminNotification({
        prefKey: 'onPlatformAlert',
        badge: sevLabel,
        title,
        summary,
        lines: [
          ...lines,
          `触发时间：${new Date(now).toLocaleString('zh-CN', { hour12: false })}`,
        ],
        kind: 'admin:alert',
      })
      if (!dispatchRes.skipped && dispatchRes.sent > 0) {
        db.prepare('UPDATE alert_events SET notified = 1 WHERE id = ?').run(alertId)
      }
      return { id: alertId, notified: Boolean(!dispatchRes.skipped && dispatchRes.sent > 0) }
    } catch {
      return { id: alertId, notified: false }
    }
  }

  /** 接入访问日志的实时 HTTP 事件流 */
  function onHttpEvent(entry) {
    if (!entry) return
    const cfg = getAlertConfig()
    if (!cfg.enabled) return

    const now = Date.now()
    const ip = String(entry.ip || 'unknown')
    const status = Number(entry.status || 200)
    const pathStr = String(entry.path || '/')
    const userEmail = String(entry.userEmail || '')

    // 1. 服务端 5xx 错误激增检测
    if (cfg.error5xxEnabled && status >= 500) {
      error5xxWindow.push({ ts: now, path: pathStr, status, ip, userEmail })
      pruneArray(error5xxWindow, now - cfg.error5xxWindowMinutes * 60_000)
      if (error5xxWindow.length >= cfg.error5xxThreshold) {
        const samplePaths = [...new Set(error5xxWindow.slice(-5).map((e) => `${e.status} ${e.path}`))]
        void emitAlert({
          ruleKey: 'error_5xx',
          dedupeKey: 'error_5xx:global',
          severity: 'critical',
          title: `服务端 ${cfg.error5xxWindowMinutes} 分钟内发生 ${error5xxWindow.length} 次 5xx 异常`,
          summary: '轻匣后端短时间内出现多次 5xx 服务端报错，建议尽快查看访问日志排查上游或服务状态。',
          lines: [
            `统计窗口：最近 ${cfg.error5xxWindowMinutes} 分钟（阈值 ${cfg.error5xxThreshold} 次）`,
            `最近触发 IP：${ip}${userEmail ? `（${userEmail}）` : ''}`,
            `代表异常路径：${samplePaths.join('；')}`,
          ],
          details: { count: error5xxWindow.length, samplePaths, lastIp: ip },
          sourceIp: ip,
          userEmail,
        })
      }
    }

    // 2. 单 IP 鉴权失败 / 频控触发（401 / 403 / 429）
    if (cfg.authBruteforceEnabled && (status === 401 || status === 403 || status === 429)) {
      let arr = authFailByIp.get(ip)
      if (!arr) {
        arr = []
        authFailByIp.set(ip, arr)
      }
      arr.push({ ts: now, path: pathStr, status, userEmail })
      pruneArray(arr, now - cfg.authBruteforceWindowMinutes * 60_000)
      if (arr.length >= cfg.authBruteforceThreshold) {
        const samplePaths = [...new Set(arr.slice(-5).map((e) => `${e.status} ${e.path}`))]
        void emitAlert({
          ruleKey: 'auth_bruteforce',
          dedupeKey: `auth_bruteforce:${ip}`,
          severity: 'warning',
          title: `疑似异常探测：IP ${ip} 连续触发 ${arr.length} 次鉴权/限流拒绝`,
          summary: `来源 IP ${ip} 在最近 ${cfg.authBruteforceWindowMinutes} 分钟内频繁返回 401/403/429，可能存在口令试探或刷验证码行为。`,
          lines: [
            `来源 IP：${ip}${userEmail ? `（关联账号：${userEmail}）` : '（未登录游客）'}`,
            `触发次数：${arr.length} 次 / ${cfg.authBruteforceWindowMinutes} 分钟（阈值 ${cfg.authBruteforceThreshold}）`,
            `目标接口：${samplePaths.join('；')}`,
            `客户端 UA：${entry.ua || 'unknown'}`,
          ],
          details: { count: arr.length, samplePaths, ua: entry.ua || '' },
          sourceIp: ip,
          userEmail,
        })
      }
    }

    // 3. 单 IP 异常高频刷接口（忽略健康检查探活）
    if (cfg.ipSpikeEnabled && pathStr !== '/healthz') {
      let arr = reqCountByIp.get(ip)
      if (!arr) {
        arr = []
        reqCountByIp.set(ip, arr)
      }
      arr.push({ ts: now, path: pathStr, userEmail })
      pruneArray(arr, now - cfg.ipSpikeWindowMinutes * 60_000)
      if (arr.length >= cfg.ipSpikeThreshold) {
        const topPaths = [...new Set(arr.slice(-8).map((e) => e.path))].slice(0, 4)
        void emitAlert({
          ruleKey: 'ip_spike',
          dedupeKey: `ip_spike:${ip}`,
          severity: 'warning',
          title: `高频访问预警：IP ${ip} 在 ${cfg.ipSpikeWindowMinutes} 分钟内发起 ${arr.length} 次请求`,
          summary: `单 IP 请求频率超过预警阈值（${cfg.ipSpikeThreshold} 次 / ${cfg.ipSpikeWindowMinutes} 分钟），请确认是否为爬虫扫描或异常轮询。`,
          lines: [
            `来源 IP：${ip}${userEmail ? `（关联账号：${userEmail}）` : '（未登录游客）'}`,
            `最近访问路径：${topPaths.join('、')}`,
            `客户端 UA：${entry.ua || 'unknown'}`,
          ],
          details: { count: arr.length, topPaths, ua: entry.ua || '' },
          sourceIp: ip,
          userEmail,
        })
      }
    }
  }

  /** 定时巡检宿主机内存与磁盘空间（同时清理过期的内存滑窗 Map） */
  function checkSystemResources() {
    const now = Date.now()
    // 清理长期无活动的 IP 滑窗键，防止 Map 无限增长
    for (const [k, arr] of authFailByIp) {
      pruneArray(arr, now - 60 * 60_000)
      if (arr.length === 0) authFailByIp.delete(k)
    }
    for (const [k, arr] of reqCountByIp) {
      pruneArray(arr, now - 30 * 60_000)
      if (arr.length === 0) reqCountByIp.delete(k)
    }

    const cfg = getAlertConfig()
    if (!cfg.enabled) return

    const health = getSystemHealthSnapshot()

    if (cfg.highMemoryEnabled && health.memory.usedPercent >= cfg.highMemoryPercent) {
      const totalGb = (health.memory.totalBytes / 1024 ** 3).toFixed(1)
      const usedGb = (health.memory.usedBytes / 1024 ** 3).toFixed(1)
      const rssMb = Math.round(health.memory.processRssBytes / 1024 ** 2)
      void emitAlert({
        ruleKey: 'high_memory',
        dedupeKey: 'high_memory:host',
        severity: 'critical',
        title: `主机内存占用过高：已达 ${health.memory.usedPercent}%`,
        summary: `当前主机内存使用率已超过设定阈值（${cfg.highMemoryPercent}%），建议检查是否有大文件任务或后台进程占用过高。`,
        lines: [
          `宿主机：${health.hostname}（${health.platform}）`,
          `内存使用：${usedGb} GB / ${totalGb} GB（${health.memory.usedPercent}%）`,
          `轻匣 Node 进程常驻内存 (RSS)：${rssMb} MB`,
        ],
        details: health.memory,
      })
    }

    if (cfg.lowDiskEnabled && health.disk && health.disk.freeMb < cfg.lowDiskFreeMb) {
      const freeGb = (health.disk.freeMb / 1024).toFixed(2)
      const totalGb = (health.disk.totalBytes / 1024 ** 3).toFixed(1)
      void emitAlert({
        ruleKey: 'low_disk',
        dedupeKey: 'low_disk:host',
        severity: 'critical',
        title: `磁盘剩余空间不足：仅剩 ${freeGb} GB`,
        summary: `轻匣数据目录所在磁盘剩余空间已低于阈值（${cfg.lowDiskFreeMb} MB），请及时清理磁力缓存或日志目录以防写入失败。`,
        lines: [
          `检测路径：${health.disk.path}`,
          `剩余空间：${freeGb} GB / 总计 ${totalGb} GB（已用 ${health.disk.usedPercent}%）`,
        ],
        details: health.disk,
      })
    }
  }

  /** 服务启动通知（仅当开启 serverStartupEnabled 时触发） */
  function notifyStartup() {
    const cfg = getAlertConfig()
    if (!cfg.enabled || !cfg.serverStartupEnabled) return
    const health = getSystemHealthSnapshot()
    void emitAlert({
      ruleKey: 'server_startup',
      dedupeKey: `server_startup:${Date.now()}`,
      severity: 'info',
      title: `轻匣服务已启动（${health.hostname}）`,
      summary: '轻匣独立 Node.js 后端进程已启动并完成初始化，如非计划内重启请检查宿主机电源或系统日志。',
      lines: [
        `主机环境：${health.hostname}（${health.platform} · Node ${health.nodeVersion}）`,
        `监听端口：${serverConfig.host}:${serverConfig.port}`,
      ],
      details: { hostname: health.hostname, nodeVersion: health.nodeVersion },
      bypassCooldown: true,
    })
  }

  /** 管理员手动触发一条演练测试预警 */
  async function triggerTestAlert(adminUser) {
    const health = getSystemHealthSnapshot()
    return emitAlert({
      ruleKey: 'test_alert',
      dedupeKey: `test_alert:${Date.now()}`,
      severity: 'warning',
      title: '平台预警演练测试通知',
      summary: `管理员 ${adminUser?.nickname || 'Admin'} 手动触发了一次平台预警演练，用于验证告警落库与邮件推送链路是否畅通。`,
      lines: [
        `触发管理员：${adminUser?.nickname || ''} (${adminUser?.email || ''})`,
        `当前内存占用：${health.memory.usedPercent}%`,
        health.disk ? `数据盘剩余空间：${(health.disk.freeMb / 1024).toFixed(2)} GB` : '',
      ].filter(Boolean),
      details: { triggeredBy: adminUser?.email || '', health },
      userEmail: adminUser?.email || '',
      bypassCooldown: true,
    })
  }

  // 每 60 秒巡检一次宿主机资源
  const timer = setInterval(checkSystemResources, 60_000)
  timer.unref()

  return {
    onHttpEvent,
    checkSystemResources,
    notifyStartup,
    triggerTestAlert,
    close() {
      clearInterval(timer)
    },
  }
}
