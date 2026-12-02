import { LunarDay, LunarMonth, SolarDay } from 'tyme4ts'
import type { ComputedCountdown, CountdownItem, LunarDateSpec } from './types'

const STORAGE_KEY = 'litebox.countdown.items.v1'
const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
const LUNAR_MONTH_NAMES = [
  '正月',
  '二月',
  '三月',
  '四月',
  '五月',
  '六月',
  '七月',
  '八月',
  '九月',
  '十月',
  '冬月',
  '腊月',
]
const LUNAR_DAY_NAMES = [
  '初一', '初二', '初三', '初四', '初五', '初六', '初七', '初八', '初九', '初十',
  '十一', '十二', '十三', '十四', '十五', '十六', '十七', '十八', '十九', '二十',
  '廿一', '廿二', '廿三', '廿四', '廿五', '廿六', '廿七', '廿八', '廿九', '三十',
]
const MILESTONES = [50, 100, 200, 300, 365, 500, 520, 666, 888, 1000, 1314, 1500, 2000, 3000, 3650, 5000, 10000]

const pad2 = (n: number) => String(n).padStart(2, '0')

export function formatYmd(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

export function parseYmd(ymd: string): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || '').trim())
  if (!m) {
    const now = new Date()
    return new Date(now.getFullYear(), now.getMonth(), now.getDate())
  }
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 0, 0, 0, 0)
}

export function addDaysYmd(ymd: string, delta: number): string {
  const d = parseYmd(ymd)
  d.setDate(d.getDate() + delta)
  return formatYmd(d)
}

export function diffDaysYmd(fromYmd: string, toYmd: string): number {
  const a = parseYmd(fromYmd)
  const b = parseYmd(toYmd)
  return Math.round((b.getTime() - a.getTime()) / 86400_000)
}

export function formatLunarLabel(month: number, day: number, isLeap = false): string {
  const mName = LUNAR_MONTH_NAMES[Math.max(0, Math.min(11, month - 1))] || `${month}月`
  const dName = LUNAR_DAY_NAMES[Math.max(0, Math.min(29, day - 1))] || `${day}日`
  return `${isLeap ? '闰' : ''}${mName}${dName}`
}

export const LUNAR_MONTH_OPTIONS = LUNAR_MONTH_NAMES.map((name, idx) => ({ value: idx + 1, label: name }))
export const LUNAR_DAY_OPTIONS = LUNAR_DAY_NAMES.map((name, idx) => ({ value: idx + 1, label: name }))

/** 将指定农历年份 + 农历月日安全转换为公历 YYYY-MM-DD（兼容无闰月与小月廿九回退） */
export function lunarToSolarYmd(lunarYear: number, month: number, day: number, isLeap = false): string | null {
  try {
    let targetMonth = month
    if (isLeap) {
      try {
        LunarMonth.fromYm(lunarYear, -month)
        targetMonth = -month
      } catch {
        targetMonth = month
      }
    }
    const lm = LunarMonth.fromYm(lunarYear, targetMonth)
    const maxDay = lm.getDayCount()
    const ld = LunarDay.fromYmd(lunarYear, targetMonth, Math.min(day, maxDay))
    const sd = ld.getSolarDay()
    return `${sd.getYear()}-${pad2(sd.getMonth())}-${pad2(sd.getDay())}`
  } catch {
    return null
  }
}

/** 计算某个农历月日在当前前后共 6 年的精准公历日期数组（同步给零依赖后端定时发信使用） */
export function buildUpcomingLunarSolarDates(lunar: LunarDateSpec, refDate = new Date()): string[] {
  const curYear = refDate.getFullYear()
  const list: string[] = []
  for (let y = curYear - 1; y <= curYear + 5; y++) {
    const ymd = lunarToSolarYmd(y, lunar.month, lunar.day, Boolean(lunar.isLeap))
    if (ymd) list.push(ymd)
  }
  return [...new Set(list)].sort()
}

/** 获取公历 YYYY-MM-DD 对应的农历可读标签（如 "农历五月初二"） */
export function solarYmdToLunarDisplay(ymd: string): string {
  try {
    const d = parseYmd(ymd)
    const ld = SolarDay.fromYmd(d.getFullYear(), d.getMonth() + 1, d.getDate()).getLunarDay()
    const m = ld.getMonth()
    const isLeap = m < 0
    return `农历${formatLunarLabel(Math.abs(m), ld.getDay(), isLeap)}`
  } catch {
    return ''
  }
}

/** 将倒数日对象归一化，自动补齐农历预计算公历数组 */
export function prepareCountdownPayload(item: Omit<CountdownItem, 'id' | 'createdAt' | 'updatedAt'>): Omit<CountdownItem, 'id' | 'createdAt' | 'updatedAt'> {
  const durationDays = Math.max(1, Math.min(365, Math.round(Number(item.durationDays) || 1)))
  if (item.calendar === 'lunar' && item.lunar) {
    const label = formatLunarLabel(item.lunar.month, item.lunar.day, item.lunar.isLeap)
    const lunar: LunarDateSpec = { ...item.lunar, label }
    const upcomingSolarDates = buildUpcomingLunarSolarDates(lunar)
    const todayYmd = formatYmd(new Date())
    const nextStart =
      upcomingSolarDates.find((s) => diffDaysYmd(todayYmd, addDaysYmd(s, durationDays - 1)) >= 0) ||
      upcomingSolarDates[0] ||
      item.startDate
    return {
      ...item,
      durationDays,
      lunar,
      startDate: item.repeatRule === 'yearly' ? nextStart : item.startDate || nextStart,
      upcomingSolarDates,
    }
  }
  return {
    ...item,
    durationDays,
    lunar: null,
    upcomingSolarDates: [],
  }
}

/** 计算单条倒数日在给定当前时刻 now 的全部状态（含持续天数三态、实时时分秒、周年与里程碑） */
export function computeCountdown(item: CountdownItem, now = new Date()): ComputedCountdown {
  const todayYmd = formatYmd(now)
  const durationDays = Math.max(1, Math.min(365, Math.round(Number(item.durationDays) || 1)))
  const baseDate = parseYmd(item.startDate)

  const evaluate = (startYmd: string) => {
    const endYmd = addDaysYmd(startYmd, durationDays - 1)
    const daysUntilStart = diffDaysYmd(todayYmd, startYmd)
    const daysUntilEnd = diffDaysYmd(todayYmd, endYmd)
    let phase: 'upcoming' | 'ongoing' | 'past' = 'upcoming'
    let currentDayIndex = 0
    let remainingSpanDays = 0
    let spanProgress = 0

    if (daysUntilStart <= 0 && daysUntilEnd >= 0) {
      phase = 'ongoing'
      currentDayIndex = Math.abs(daysUntilStart) + 1
      remainingSpanDays = daysUntilEnd
      // 按当天已过小时数做更细腻的跨度进度条
      const dayFraction = (now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds()) / 86400
      spanProgress = Math.min(100, Math.max(4, Math.round(((currentDayIndex - 1 + dayFraction) / durationDays) * 100)))
    } else if (daysUntilEnd < 0) {
      phase = 'past'
      spanProgress = 100
    }

    return { startYmd, endYmd, daysUntilStart, daysUntilEnd, phase, currentDayIndex, remainingSpanDays, spanProgress }
  }

  let chosen = evaluate(item.startDate)
  const effectiveRepeat = item.mode === 'anniversary' && item.repeatRule === 'none' ? 'yearly' : item.repeatRule

  if (item.calendar === 'lunar' && item.lunar && effectiveRepeat === 'yearly') {
    const candidates =
      item.upcomingSolarDates && item.upcomingSolarDates.length > 0
        ? [...item.upcomingSolarDates].sort()
        : buildUpcomingLunarSolarDates(item.lunar, now)
    for (const s of candidates) {
      const res = evaluate(s)
      if (res.daysUntilEnd >= 0) {
        chosen = res
        break
      }
    }
  } else if (effectiveRepeat === 'yearly') {
    const m = baseDate.getMonth()
    const d = baseDate.getDate()
    for (let dy = -1; dy <= 2; dy++) {
      const y = now.getFullYear() + dy
      const maxD = new Date(y, m + 1, 0).getDate()
      const cand = `${y}-${pad2(m + 1)}-${pad2(Math.min(d, maxD))}`
      const res = evaluate(cand)
      if (res.daysUntilEnd >= 0) {
        chosen = res
        break
      }
    }
  } else if (effectiveRepeat === 'monthly') {
    const d = baseDate.getDate()
    for (let dm = -1; dm <= 2; dm++) {
      const ref = new Date(now.getFullYear(), now.getMonth() + dm, 1)
      const y = ref.getFullYear()
      const m = ref.getMonth()
      const maxD = new Date(y, m + 1, 0).getDate()
      const cand = `${y}-${pad2(m + 1)}-${pad2(Math.min(d, maxD))}`
      const res = evaluate(cand)
      if (res.daysUntilEnd >= 0) {
        chosen = res
        break
      }
    }
  } else if (effectiveRepeat === 'weekly') {
    const targetDow = baseDate.getDay()
    const delta = targetDow - now.getDay() - 7
    for (let step = 0; step < 3; step++) {
      const cand = addDaysYmd(todayYmd, delta + step * 7)
      const res = evaluate(cand)
      if (res.daysUntilEnd >= 0) {
        chosen = res
        break
      }
    }
  }

  // 计算实时时分秒倒计时
  let targetMs: number
  if (chosen.phase === 'ongoing') {
    const endD = parseYmd(chosen.endYmd)
    targetMs = new Date(endD.getFullYear(), endD.getMonth(), endD.getDate(), 23, 59, 59, 999).getTime()
  } else {
    const startD = parseYmd(chosen.startYmd)
    const [hh, mm] = (item.showTime && /^\d{2}:\d{2}$/.test(item.startTime) ? item.startTime : '00:00')
      .split(':')
      .map(Number)
    targetMs = new Date(startD.getFullYear(), startD.getMonth(), startD.getDate(), hh || 0, mm || 0, 0, 0).getTime()
  }

  const diffSec = Math.max(0, Math.floor((targetMs - now.getTime()) / 1000))
  const hms = {
    days: Math.floor(diffSec / 86400),
    hours: Math.floor((diffSec % 86400) / 3600),
    minutes: Math.floor((diffSec % 3600) / 60),
    seconds: diffSec % 60,
  }

  // 累计天数、周年数与百日/千日里程碑
  const rawElapsed = diffDaysYmd(item.startDate, todayYmd)
  const elapsedDays = rawElapsed >= 0 ? rawElapsed + 1 : 0
  let nextAnniversaryNumber: number | null = null
  if (item.mode === 'anniversary' || effectiveRepeat === 'yearly') {
    const yDiff = parseYmd(chosen.startYmd).getFullYear() - baseDate.getFullYear()
    if (yDiff > 0) nextAnniversaryNumber = yDiff
  }

  let nextMilestone: ComputedCountdown['nextMilestone'] = null
  if (item.mode === 'anniversary' && rawElapsed >= 0) {
    const hit = MILESTONES.find((m) => m > elapsedDays)
    if (hit) {
      const daysLeft = hit - elapsedDays
      nextMilestone = { targetDays: hit, daysLeft, dateYmd: addDaysYmd(todayYmd, daysLeft) }
    }
  }

  const startDow = WEEKDAYS[parseYmd(chosen.startYmd).getDay()]
  const endDow = WEEKDAYS[parseYmd(chosen.endYmd).getDay()]
  const weekdayDisplay = durationDays > 1 ? `${startDow} 至 ${endDow}` : startDow
  const lunarDisplay = solarYmdToLunarDisplay(chosen.startYmd)

  return {
    ...chosen,
    durationDays,
    hms,
    elapsedDays,
    nextAnniversaryNumber,
    nextMilestone,
    lunarDisplay,
    weekdayDisplay,
  }
}

/** 智能排序：置顶优先 -> 进行中 -> 即将到来（越近越前） -> 纪念日 -> 已结束 */
export function sortCountdowns(items: CountdownItem[], now = new Date()): { item: CountdownItem; computed: ComputedCountdown }[] {
  const list = items.map((item) => ({ item, computed: computeCountdown(item, now) }))
  const rankPhase = (item: CountdownItem, c: ComputedCountdown) => {
    if (c.phase === 'ongoing') return 0
    if (item.mode === 'countdown' && c.phase === 'upcoming') return 1
    if (item.mode === 'anniversary') return 2
    return 3
  }
  return list.sort((a, b) => {
    if (a.item.pinned !== b.item.pinned) return a.item.pinned ? -1 : 1
    const ra = rankPhase(a.item, a.computed)
    const rb = rankPhase(b.item, b.computed)
    if (ra !== rb) return ra - rb
    if (ra === 1 || ra === 2) return a.computed.daysUntilStart - b.computed.daysUntilStart
    if (ra === 0) return a.computed.remainingSpanDays - b.computed.remainingSpanDays
    return b.computed.daysUntilEnd - a.computed.daysUntilEnd
  })
}

// ============================================================================
// 标准 .ics 日历文件导出（支持多日持续事件与循环规则，可导入 iOS / macOS / Outlook）
// ============================================================================

function escIcs(text: string): string {
  return String(text || '')
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r?\n/g, '\\n')
}

export function buildCountdownIcs(items: CountdownItem[], now = new Date()): string {
  const stamp = `${now.getUTCFullYear()}${pad2(now.getUTCMonth() + 1)}${pad2(now.getUTCDate())}T${pad2(now.getUTCHours())}${pad2(now.getUTCMinutes())}${pad2(now.getUTCSeconds())}Z`
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//LiteBox//Countdown Days//ZH',
    'CALSCALE:GREGORIAN',
    'X-WR-CALNAME:轻匣倒数日',
  ]

  for (const item of items) {
    const c = computeCountdown(item, now)
    const dtStart = c.startYmd.replace(/-/g, '')
    // RFC 5545：全天事件 DTEND 为排他结束日期，持续 N 天即 start + N 天
    const dtEnd = addDaysYmd(c.startYmd, c.durationDays).replace(/-/g, '')

    lines.push('BEGIN:VEVENT')
    lines.push(`UID:litebox-countdown-${item.id}@litebox.local`)
    lines.push(`DTSTAMP:${stamp}`)
    lines.push(`DTSTART;VALUE=DATE:${dtStart}`)
    lines.push(`DTEND;VALUE=DATE:${dtEnd}`)
    lines.push(`SUMMARY:${escIcs(`${item.icon ? `${item.icon} ` : ''}${item.title}${c.durationDays > 1 ? `（共${c.durationDays}天）` : ''}`)}`)
    if (item.note) {
      lines.push(`DESCRIPTION:${escIcs(item.note)}`)
    }
    if (item.calendar === 'solar' && item.repeatRule !== 'none') {
      const freqMap = { yearly: 'YEARLY', monthly: 'MONTHLY', weekly: 'WEEKLY' } as const
      lines.push(`RRULE:FREQ=${freqMap[item.repeatRule]}`)
    }
    if (item.remindEnabled && item.remindOffsets.length > 0) {
      const leadDays = Math.max(...item.remindOffsets)
      lines.push('BEGIN:VALARM')
      lines.push('ACTION:DISPLAY')
      lines.push(`DESCRIPTION:${escIcs(item.title)}`)
      lines.push(`TRIGGER:-P${leadDays}D`)
      lines.push('END:VALARM')
    }
    lines.push('END:VEVENT')
  }

  lines.push('END:VCALENDAR')
  return `${lines.join('\r\n')}\r\n`
}

// ============================================================================
// 本地存储兜底 + 登录态云端 SQLite API 同步
// ============================================================================

export function loadLocalCountdowns(): CountdownItem[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

export function saveLocalCountdowns(items: CountdownItem[]) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(items))
  } catch {
    // 忽略存储满
  }
}

export function clearLocalCountdowns() {
  try {
    localStorage.removeItem(STORAGE_KEY)
  } catch {
    // 忽略
  }
}

async function cloudApi<T>(url: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(url, {
    credentials: 'include',
    headers: {
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init.headers || {}),
    },
    ...init,
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data?.message || `请求失败（HTTP ${res.status}）`)
  return data as T
}

export function fetchCloudCountdowns() {
  return cloudApi<{ ok: boolean; mailConfigured: boolean; items: CountdownItem[] }>('/api/countdowns')
}

export function createCloudCountdown(payload: Omit<CountdownItem, 'id' | 'createdAt' | 'updatedAt'>) {
  return cloudApi<{ ok: boolean; item: CountdownItem }>('/api/countdowns', {
    method: 'POST',
    body: JSON.stringify(payload),
  })
}

export function updateCloudCountdown(id: string, patch: Partial<CountdownItem>) {
  return cloudApi<{ ok: boolean; item: CountdownItem }>(`/api/countdowns/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  })
}

export function deleteCloudCountdown(id: string) {
  return cloudApi<{ ok: boolean; id: string }>(`/api/countdowns/${id}`, { method: 'DELETE' })
}

export function importCloudCountdowns(items: CountdownItem[]) {
  return cloudApi<{ ok: boolean; importedCount: number; items: CountdownItem[] }>('/api/countdowns/import', {
    method: 'POST',
    body: JSON.stringify({ items }),
  })
}

export function sendCountdownTestEmail(id: string) {
  return cloudApi<{ ok: boolean; to: string; message: string }>(`/api/countdowns/${id}/test`, {
    method: 'POST',
  })
}
