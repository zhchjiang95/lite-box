/**
 * 轻匣（LiteBox）倒数日后台定时邮件调度引擎（零第三方依赖）
 *
 * 核心能力：
 * - 每 60 秒扫描 SQLite reminders 表中 kind='countdown' 且 enabled=1 的记录
 * - 支持：
 *   1) 多日持续事件（如高考 3 天、国庆 7 天）：支持提前 N 天、开始当天，以及可选「持续期间每日提醒（第 X/N 天）」
 *   2) 公历循环（none / yearly / monthly / weekly）与农历每年循环（读取 upcomingSolarDates）
 *   3) 自定义提醒时刻（如 08:30），且兼容电脑休眠/开机晚于提醒时刻的同日补发
 * - 幂等防重发：基于 notification_logs.kind = 'countdown:<id>:<cycleStartYmd>:<tag>' 精确去重，
 *   服务重启或电脑重启绝不会重复轰炸同一封提醒邮件
 * - 联动管理后台 onCountdownDigest 抄送开关
 */

import { getDb } from './db.mjs'
import { getMailStatus, sendNotificationEmail } from './mailer.mjs'
import { dispatchAdminNotification } from './notify.mjs'

const pad2 = (n) => String(n).padStart(2, '0')

/** 格式化本地日期 YYYY-MM-DD */
export function formatLocalYmd(d = new Date()) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

/** 将 YYYY-MM-DD 解析为本地 00:00:00 的 Date */
export function parseLocalYmd(ymd) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || '').trim())
  if (!m) return null
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 0, 0, 0, 0)
}

/** 对 YYYY-MM-DD 增减天数 */
export function addDaysYmd(ymd, deltaDays) {
  const d = parseLocalYmd(ymd)
  if (!d) return ymd
  d.setDate(d.getDate() + deltaDays)
  return formatLocalYmd(d)
}

/** 计算两个 YYYY-MM-DD 之间相差天数（b - a） */
export function diffDaysYmd(aYmd, bYmd) {
  const a = parseLocalYmd(aYmd)
  const b = parseLocalYmd(bYmd)
  if (!a || !b) return 0
  return Math.round((b.getTime() - a.getTime()) / 86400_000)
}

/** 按重复规则与持续天数，解析相对于 todayYmd 的「当前进行中或下一次」周期起止日期 */
export function resolveActiveOccurrence(payload, repeatRule, todayYmd) {
  const durationDays = Math.max(1, Math.min(365, Math.round(Number(payload?.durationDays) || 1)))
  const baseStart = String(payload?.startDate || '').trim()
  const baseDate = parseLocalYmd(baseStart)
  const todayDate = parseLocalYmd(todayYmd)
  if (!baseDate || !todayDate) return null

  const buildResult = (startYmd) => {
    const endYmd = addDaysYmd(startYmd, durationDays - 1)
    const daysUntilStart = diffDaysYmd(todayYmd, startYmd)
    const daysUntilEnd = diffDaysYmd(todayYmd, endYmd)
    let phase = 'upcoming'
    let currentDayIndex = 0
    if (daysUntilStart <= 0 && daysUntilEnd >= 0) {
      phase = 'ongoing'
      currentDayIndex = Math.abs(daysUntilStart) + 1
    } else if (daysUntilEnd < 0) {
      phase = 'past'
    }
    return { startYmd, endYmd, durationDays, daysUntilStart, daysUntilEnd, phase, currentDayIndex }
  }

  // 农历每年循环：优先使用前端 tyme4ts 预计算的精准公历日期列表
  if (payload?.calendar === 'lunar' && repeatRule === 'yearly' && Array.isArray(payload.upcomingSolarDates)) {
    const candidates = payload.upcomingSolarDates
      .filter((s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s))
      .sort()
    for (const s of candidates) {
      const res = buildResult(s)
      if (res.daysUntilEnd >= 0) return res
    }
    if (candidates.length > 0) return buildResult(candidates[candidates.length - 1])
  }

  // 单次事件（不重复）
  if (!repeatRule || repeatRule === 'none') {
    return buildResult(baseStart)
  }

  const baseMonth = baseDate.getMonth()
  const baseDay = baseDate.getDate()

  // 每年公历循环
  if (repeatRule === 'yearly') {
    for (let offsetYear = -1; offsetYear <= 2; offsetYear++) {
      const y = todayDate.getFullYear() + offsetYear
      const maxDay = new Date(y, baseMonth + 1, 0).getDate()
      const cand = `${y}-${pad2(baseMonth + 1)}-${pad2(Math.min(baseDay, maxDay))}`
      const res = buildResult(cand)
      if (res.daysUntilEnd >= 0) return res
    }
    return buildResult(baseStart)
  }

  // 每月循环（自动对齐月末，如 31 号在 2 月对齐 28/29 号）
  if (repeatRule === 'monthly') {
    for (let offsetMonth = -1; offsetMonth <= 2; offsetMonth++) {
      const ref = new Date(todayDate.getFullYear(), todayDate.getMonth() + offsetMonth, 1)
      const y = ref.getFullYear()
      const m = ref.getMonth()
      const maxDay = new Date(y, m + 1, 0).getDate()
      const cand = `${y}-${pad2(m + 1)}-${pad2(Math.min(baseDay, maxDay))}`
      const res = buildResult(cand)
      if (res.daysUntilEnd >= 0) return res
    }
    return buildResult(baseStart)
  }

  // 每周循环
  if (repeatRule === 'weekly') {
    const targetDow = baseDate.getDay()
    const todayDow = todayDate.getDay()
    // 从本周向前找一周，避免跨周进行中的多日事件漏掉
    let delta = targetDow - todayDow - 7
    for (let step = 0; step < 3; step++) {
      const cand = addDaysYmd(todayYmd, delta + step * 7)
      const res = buildResult(cand)
      if (res.daysUntilEnd >= 0) return res
    }
    return buildResult(baseStart)
  }

  return buildResult(baseStart)
}

/** 判断当前本地时间是否已到达用户设定的提醒时刻（如 "08:30"） */
function hasReachedRemindTime(now, remindTimeStr) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(remindTimeStr || '08:30').trim())
  const targetH = m ? Math.min(23, Math.max(0, Number(m[1]))) : 8
  const targetM = m ? Math.min(59, Math.max(0, Number(m[2]))) : 30
  const curMinutes = now.getHours() * 60 + now.getMinutes()
  const targetMinutes = targetH * 60 + targetM
  return curMinutes >= targetMinutes
}

/** 检查指定幂等 key 是否已成功发送过 */
function alreadySent(db, dedupeKind) {
  const row = db
    .prepare("SELECT id FROM notification_logs WHERE kind = ? AND status = 'sent' LIMIT 1")
    .get(dedupeKind)
  return Boolean(row)
}

/** 构造单条倒数日提醒邮件内容并投递 */
export async function sendCountdownReminderMail({
  reminderId,
  userId,
  toEmail,
  title,
  payload,
  occ,
  tag,
  isTest = false,
}) {
  const spanDesc =
    occ.durationDays > 1
      ? `${occ.startYmd} 至 ${occ.endYmd}（共持续 ${occ.durationDays} 天）`
      : occ.startYmd
  const startTimeNote = payload?.showTime && payload?.startTime ? ` ${payload.startTime}` : ''
  const lunarNote =
    payload?.calendar === 'lunar' && payload?.lunar?.label ? `（农历 ${payload.lunar.label}）` : ''

  let badge = isTest ? '倒数日提醒测试' : '倒数日提醒'
  let headline = ''
  let summary = ''

  if (occ.phase === 'ongoing') {
    if (occ.durationDays > 1) {
      headline = `「${title}」正在进行中（第 ${occ.currentDayIndex} / ${occ.durationDays} 天）`
      const remain = occ.durationDays - occ.currentDayIndex
      summary =
        remain > 0
          ? `今天是「${title}」的第 ${occ.currentDayIndex} 天，距离结束还有 ${remain} 天，请合理安排节奏。`
          : `今天是「${title}」的最后一天（第 ${occ.durationDays} / ${occ.durationDays} 天），加油收官！`
    } else {
      headline = `今天就是「${title}」！`
      summary = `你关注的日程「${title}」已于今日${startTimeNote}到来，祝一切顺利！`
    }
  } else if (occ.daysUntilStart > 0) {
    headline = `距离「${title}」还有 ${occ.daysUntilStart} 天`
    summary =
      occ.daysUntilStart === 1
        ? `明天就是「${title}」${startTimeNote}，别忘了做好最后准备！`
        : `你设定的重要日程「${title}」将在 ${occ.daysUntilStart} 天后到来，提前为你提醒。`
  } else {
    headline = `「${title}」已过去 ${Math.abs(occ.daysUntilEnd)} 天`
    summary = `这是一封倒数日邮件通知测试，确认你的邮件提醒配置正常。`
  }

  const lines = [
    `日程周期：${spanDesc}${startTimeNote}${lunarNote}`,
    payload?.note ? `备注说明：${payload.note}` : '',
    `提醒时刻：每日 ${payload?.remindTime || '08:30'}`,
  ].filter(Boolean)

  const kind = isTest ? `countdown:test:${reminderId}` : `countdown:${reminderId}:${occ.startYmd}:${tag}`

  const res = await sendNotificationEmail({
    to: toEmail,
    badge,
    title: headline,
    summary,
    lines,
    kind,
    userId,
  })

  // 非测试的正式到期提醒，若管理员开启了「倒数日与日程到期抄送」，同步抄送管理员（不重复发给本人）
  if (!isTest) {
    void dispatchAdminNotification({
      prefKey: 'onCountdownDigest',
      badge: '倒数日抄送',
      title: headline,
      summary: `用户提醒邮件已触发（收件人：${toEmail}）：${summary}`,
      lines,
      kind: `admin:countdown:${reminderId}:${occ.startYmd}:${tag}`,
      excludeEmails: [toEmail],
    })
  }

  return res
}

/** 创建倒数日定时邮件调度器 */
export function createCountdownScheduler() {
  let running = false

  async function scanAndNotify() {
    if (running) return
    const db = getDb()
    if (!db) return
    const mailStatus = getMailStatus()
    if (!mailStatus.configured) return

    running = true
    try {
      const now = new Date()
      const todayYmd = formatLocalYmd(now)

      const rows = db
        .prepare(
          `SELECT r.id, r.user_id, r.title, r.repeat_rule, r.payload_json, r.enabled,
                  u.email AS user_email
           FROM reminders r
           JOIN users u ON u.id = r.user_id
           WHERE r.kind = 'countdown' AND r.enabled = 1`,
        )
        .all()

      for (const row of rows) {
        let payload = {}
        try {
          payload = JSON.parse(String(row.payload_json || '{}'))
        } catch {
          payload = {}
        }

        const remindTime = String(payload.remindTime || '08:30')
        if (!hasReachedRemindTime(now, remindTime)) continue

        const occ = resolveActiveOccurrence(payload, row.repeat_rule, todayYmd)
        if (!occ) continue

        const offsets = Array.isArray(payload.remindOffsets)
          ? payload.remindOffsets.map((n) => Math.round(Number(n))).filter((n) => Number.isFinite(n) && n >= 0)
          : [0]
        const remindDuringSpan = Boolean(payload.remindDuringSpan)
        const targetEmail = String(payload.remindEmail || '').trim() || String(row.user_email || '').trim()
        if (!targetEmail) continue

        let matchedTag = ''
        if (occ.phase === 'upcoming' && offsets.includes(occ.daysUntilStart)) {
          matchedTag = `before-${occ.daysUntilStart}d`
        } else if (occ.phase === 'ongoing') {
          if (occ.currentDayIndex === 1 && offsets.includes(0)) {
            matchedTag = 'day-1'
          } else if (occ.currentDayIndex > 1 && remindDuringSpan) {
            matchedTag = `day-${occ.currentDayIndex}`
          }
        }

        if (!matchedTag) continue

        const dedupeKind = `countdown:${row.id}:${occ.startYmd}:${matchedTag}`
        if (alreadySent(db, dedupeKind)) continue

        try {
          await sendCountdownReminderMail({
            reminderId: Number(row.id),
            userId: Number(row.user_id),
            toEmail: targetEmail,
            title: String(row.title),
            payload,
            occ,
            tag: matchedTag,
          })
          db.prepare('UPDATE reminders SET last_notified_at = ? WHERE id = ?').run(Date.now(), row.id)
        } catch (err) {
          console.error(
            `[CountdownScheduler] 提醒 #${row.id} (${row.title}) 发信失败:`,
            err instanceof Error ? err.message : err,
          )
        }
      }
    } finally {
      running = false
    }
  }

  // 启动 8 秒后执行首次检查，之后每 60 秒扫描一次
  const bootTimer = setTimeout(() => {
    void scanAndNotify()
  }, 8000)
  bootTimer.unref()

  const intervalTimer = setInterval(() => {
    void scanAndNotify()
  }, 60_000)
  intervalTimer.unref()

  return {
    scanNow: scanAndNotify,
    close() {
      clearTimeout(bootTimer)
      clearInterval(intervalTimer)
    },
  }
}
