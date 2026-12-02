/** 倒数日与纪念日类型定义、分类配色与一键常用预设模板 */

export type CountdownMode = 'countdown' | 'anniversary'
export type CalendarType = 'solar' | 'lunar'
export type RepeatRule = 'none' | 'yearly' | 'monthly' | 'weekly'
export type CountdownCategory = 'exam' | 'birthday' | 'holiday' | 'work' | 'life' | 'custom'

export interface LunarDateSpec {
  month: number // 1 ~ 12
  day: number // 1 ~ 30
  isLeap?: boolean
  label: string // 如 "正月初一"
}

export interface CountdownItem {
  id: string
  title: string
  /** countdown=倒数日（到期前倒数/进行中进度/过期正数），anniversary=纪念日（累计正数 + 周年倒数） */
  mode: CountdownMode
  /** 公历 / 农历 */
  calendar: CalendarType
  /** 公历起始日期 YYYY-MM-DD（农历模式下为最近一次/基准确认公历日期） */
  startDate: string
  /** 精确起始时刻 HH:mm（showTime=true 时用于时分秒倒计时） */
  startTime: string
  showTime: boolean
  /** 持续天数（默认 1 天；例如高考 3 天、国庆 7 天、出差 5 天） */
  durationDays: number
  repeatRule: RepeatRule
  lunar: LunarDateSpec | null
  /** 农历每年循环时由前端 tyme4ts 预计算的未来公历日期数组，供零依赖后端调度器精准发信 */
  upcomingSolarDates: string[]
  category: CountdownCategory
  color: string
  icon: string
  note: string
  pinned: boolean
  /** 邮箱定时提醒配置（登录后同步到 SQLite 并由后端调度器按时推送） */
  remindEnabled: boolean
  /** 提前几天提醒，如 [7, 3, 1, 0]（0 代表当天） */
  remindOffsets: number[]
  /** 提醒发送时刻 HH:mm，如 "08:30" */
  remindTime: string
  /** 多日持续事件（durationDays > 1）进行中是否每天发送「第 X/N 天」提醒 */
  remindDuringSpan: boolean
  /** 可选自定义收件邮箱（留空默认发往登录账号邮箱） */
  remindEmail: string
  lastNotifiedAt?: number | null
  createdAt: number
  updatedAt: number
}

export interface ComputedCountdown {
  /** 本周期（进行中或下一次）的公历开始日期 YYYY-MM-DD */
  startYmd: string
  /** 本周期的公历结束日期 YYYY-MM-DD */
  endYmd: string
  /** 持续总天数 */
  durationDays: number
  /** 当前阶段：未开始 / 进行中（单日当天或多日跨度内） / 已结束 */
  phase: 'upcoming' | 'ongoing' | 'past'
  /** 距离本周期开始天数（>0 未来，0 今天，<0 已开始） */
  daysUntilStart: number
  /** 距离本周期结束天数（>=0 未结束，<0 已结束） */
  daysUntilEnd: number
  /** 进行中时当前是第几天（1..durationDays），其余为 0 */
  currentDayIndex: number
  /** 进行中时距离结束还剩几天（0 表示最后一天） */
  remainingSpanDays: number
  /** 进行中进度百分比（0..100） */
  spanProgress: number
  /** 实时时分秒倒计时（未开始时指向开场时刻，进行中时指向结束当晚 23:59:59） */
  hms: { days: number; hours: number; minutes: number; seconds: number }
  /** 纪念日模式：从原始起始日累计经过天数（含首日，例如当天=第1天） */
  elapsedDays: number
  /** 纪念日/年度循环：即将迎来的周年数（如第 5 周年） */
  nextAnniversaryNumber: number | null
  /** 纪念日下一个整百/特殊里程碑（如 100 / 365 / 520 / 1000 天） */
  nextMilestone: { targetDays: number; daysLeft: number; dateYmd: string } | null
  /** 周期对应的农历展示文案（如 "农历五月初二"） */
  lunarDisplay: string
  /** 周期对应的星期文案（如 "周一" 或 "周一 至 周三"） */
  weekdayDisplay: string
}

export interface CategoryMeta {
  id: CountdownCategory
  label: string
  emoji: string
  color: string
  gradient: [string, string]
}

export const COUNTDOWN_CATEGORIES: CategoryMeta[] = [
  { id: 'exam', label: '考试学习', emoji: '🎓', color: '#6366f1', gradient: ['#4f46e5', '#06b6d4'] },
  { id: 'birthday', label: '生日纪念', emoji: '🎂', color: '#ec4899', gradient: ['#ec4899', '#f43f5e'] },
  { id: 'holiday', label: '假期出行', emoji: '✈️', color: '#f59e0b', gradient: ['#f59e0b', '#ef4444'] },
  { id: 'work', label: '工作财务', emoji: '💼', color: '#0ea5e9', gradient: ['#0284c7', '#2563eb'] },
  { id: 'life', label: '生活重要', emoji: '🏠', color: '#10b981', gradient: ['#10b981', '#14b8a6'] },
  { id: 'custom', label: '其他日程', emoji: '✨', color: '#8b5cf6', gradient: ['#8b5cf6', '#d946ef'] },
]

export const CATEGORY_META_MAP = Object.fromEntries(
  COUNTDOWN_CATEGORIES.map((c) => [c.id, c]),
) as Record<CountdownCategory, CategoryMeta>

export const COLOR_SWATCHES = [
  '#6366f1',
  '#ec4899',
  '#f43f5e',
  '#f59e0b',
  '#10b981',
  '#0ea5e9',
  '#8b5cf6',
  '#14b8a6',
]

export const ICON_SWATCHES = ['🎓', '🎂', '❤️', '✈️', '🧧', '💼', '💰', '🔔', '🏆', '📅', '🚀', '🌸']

export const REMIND_OFFSET_OPTIONS = [
  { days: 30, label: '提前 30 天' },
  { days: 14, label: '提前 14 天' },
  { days: 7, label: '提前 7 天' },
  { days: 3, label: '提前 3 天' },
  { days: 1, label: '提前 1 天' },
  { days: 0, label: '开始当天' },
]

export const REPEAT_RULE_LABELS: Record<RepeatRule, string> = {
  none: '仅一次',
  yearly: '每年重复',
  monthly: '每月重复',
  weekly: '每周重复',
}

export interface CountdownPreset {
  key: string
  label: string
  desc: string
  build: (today: Date) => Omit<CountdownItem, 'id' | 'createdAt' | 'updatedAt' | 'upcomingSolarDates'>
}

const pad2 = (n: number) => String(n).padStart(2, '0')
const toYmd = (y: number, m: number, d: number) => `${y}-${pad2(m)}-${pad2(d)}`

/** 计算今年或明年的固定公历日期 */
function nextFixedSolar(today: Date, month: number, day: number): string {
  const y = today.getFullYear()
  const cand = new Date(y, month - 1, day)
  const todayStart = new Date(y, today.getMonth(), today.getDate())
  return cand.getTime() >= todayStart.getTime() ? toYmd(y, month, day) : toYmd(y + 1, month, day)
}

/** 精选一键快捷模板（覆盖多日持续事件、农历、循环、财务与续费提醒） */
export const COUNTDOWN_PRESETS: CountdownPreset[] = [
  {
    key: 'gaokao',
    label: '全国高考（3天）',
    desc: '6月7日-9日 · 持续 3 天 · 精准到开考',
    build: (today) => ({
      title: '全国普通高考',
      mode: 'countdown',
      calendar: 'solar',
      startDate: nextFixedSolar(today, 6, 7),
      startTime: '09:00',
      showTime: true,
      durationDays: 3,
      repeatRule: 'yearly',
      lunar: null,
      category: 'exam',
      color: '#6366f1',
      icon: '🎓',
      note: '6月7日语文/数学，8日外语/选考，9日选考收官，提前备好身份证与准考证。',
      pinned: true,
      remindEnabled: true,
      remindOffsets: [30, 7, 1, 0],
      remindTime: '07:30',
      remindDuringSpan: true,
      remindEmail: '',
    }),
  },
  {
    key: 'kaoyan',
    label: '研究生初试（2天）',
    desc: '12月下旬 · 持续 2 天 · 考前提醒',
    build: (today) => {
      // 考研通常为 12 月倒数第二个周六
      const calcKaoyan = (year: number) => {
        const dec31 = new Date(year, 11, 31)
        const lastSatOffset = (dec31.getDay() + 1) % 7
        const lastSat = 31 - lastSatOffset
        const targetDay = lastSat - 7
        return new Date(year, 11, targetDay)
      }
      const todayStart = new Date(today.getFullYear(), today.getMonth(), today.getDate())
      let d = calcKaoyan(today.getFullYear())
      if (d.getTime() < todayStart.getTime()) d = calcKaoyan(today.getFullYear() + 1)
      return {
        title: '全国硕士研究生初试',
        mode: 'countdown',
        calendar: 'solar',
        startDate: toYmd(d.getFullYear(), d.getMonth() + 1, d.getDate()),
        startTime: '08:30',
        showTime: true,
        durationDays: 2,
        repeatRule: 'none',
        lunar: null,
        category: 'exam',
        color: '#8b5cf6',
        icon: '🏆',
        note: '持续两天：政治、英语、业务课一与业务课二。',
        pinned: false,
        remindEnabled: true,
        remindOffsets: [14, 7, 1, 0],
        remindTime: '08:00',
        remindDuringSpan: true,
        remindEmail: '',
      }
    },
  },
  {
    key: 'spring-festival',
    label: '农历春节（7天）',
    desc: '农历正月初一 · 持续 7 天 · 每年农历循环',
    build: (today) => ({
      title: '农历春节假期',
      mode: 'countdown',
      calendar: 'lunar',
      startDate: toYmd(today.getFullYear(), today.getMonth() + 1, today.getDate()),
      startTime: '00:00',
      showTime: false,
      durationDays: 7,
      repeatRule: 'yearly',
      lunar: { month: 1, day: 1, isLeap: false, label: '正月初一' },
      category: 'holiday',
      color: '#f43f5e',
      icon: '🧧',
      note: '新春佳节，阖家团圆！',
      pinned: false,
      remindEnabled: true,
      remindOffsets: [14, 7, 1, 0],
      remindTime: '09:00',
      remindDuringSpan: false,
      remindEmail: '',
    }),
  },
  {
    key: 'national-day',
    label: '国庆黄金周（7天）',
    desc: '10月1日-7日 · 持续 7 天',
    build: (today) => ({
      title: '国庆黄金周假期',
      mode: 'countdown',
      calendar: 'solar',
      startDate: nextFixedSolar(today, 10, 1),
      startTime: '00:00',
      showTime: false,
      durationDays: 7,
      repeatRule: 'yearly',
      lunar: null,
      category: 'holiday',
      color: '#f59e0b',
      icon: '✈️',
      note: '记得提前规划出行与抢票。',
      pinned: false,
      remindEnabled: true,
      remindOffsets: [14, 3, 0],
      remindTime: '09:00',
      remindDuringSpan: false,
      remindEmail: '',
    }),
  },
  {
    key: 'lunar-birthday',
    label: '农历生日',
    desc: '按农历每年自动换算公历日期',
    build: (today) => ({
      title: '重要的人 · 农历生日',
      mode: 'countdown',
      calendar: 'lunar',
      startDate: toYmd(today.getFullYear(), today.getMonth() + 1, today.getDate()),
      startTime: '09:00',
      showTime: false,
      durationDays: 1,
      repeatRule: 'yearly',
      lunar: { month: 8, day: 15, isLeap: false, label: '八月十五' },
      category: 'birthday',
      color: '#ec4899',
      icon: '🎂',
      note: '提前一周准备惊喜礼物与蛋糕！',
      pinned: false,
      remindEnabled: true,
      remindOffsets: [7, 1, 0],
      remindTime: '08:30',
      remindDuringSpan: false,
      remindEmail: '',
    }),
  },
  {
    key: 'payday',
    label: '每月发薪日',
    desc: '每月 15 日自动循环提醒',
    build: (today) => ({
      title: '每月发薪日',
      mode: 'countdown',
      calendar: 'solar',
      startDate: toYmd(today.getFullYear(), today.getMonth() + 1, 15),
      startTime: '10:00',
      showTime: false,
      durationDays: 1,
      repeatRule: 'monthly',
      lunar: null,
      category: 'work',
      color: '#10b981',
      icon: '💰',
      note: '发工资记得先做好储蓄与账单核对。',
      pinned: false,
      remindEnabled: false,
      remindOffsets: [1, 0],
      remindTime: '09:00',
      remindDuringSpan: false,
      remindEmail: '',
    }),
  },
  {
    key: 'domain-renew',
    label: '域名 / SSL 续费',
    desc: '提前 30 / 7 / 1 天自动发邮件预警',
    build: (today) => {
      const next = new Date(today.getFullYear(), today.getMonth() + 3, today.getDate())
      return {
        title: '域名与 SSL 证书到期续费',
        mode: 'countdown',
        calendar: 'solar',
        startDate: toYmd(next.getFullYear(), next.getMonth() + 1, next.getDate()),
        startTime: '09:00',
        showTime: false,
        durationDays: 1,
        repeatRule: 'yearly',
        lunar: null,
        category: 'work',
        color: '#0ea5e9',
        icon: '🔔',
        note: '提前检查域名与免费 SSL 证书续期，防止服务 HTTPS 过期中断。',
        pinned: false,
        remindEnabled: true,
        remindOffsets: [30, 7, 1, 0],
        remindTime: '09:00',
        remindDuringSpan: false,
        remindEmail: '',
      }
    },
  },
  {
    key: 'anniversary',
    label: '纪念日累计',
    desc: '正数累计天数 + 百日/千日里程碑 + 周年倒数',
    build: (today) => {
      const base = new Date(today.getFullYear() - 1, today.getMonth(), today.getDate())
      return {
        title: '在一起纪念日',
        mode: 'anniversary',
        calendar: 'solar',
        startDate: toYmd(base.getFullYear(), base.getMonth() + 1, base.getDate()),
        startTime: '00:00',
        showTime: false,
        durationDays: 1,
        repeatRule: 'yearly',
        lunar: null,
        category: 'birthday',
        color: '#f43f5e',
        icon: '❤️',
        note: '记录相伴的每一天，不错过每一个重要纪念日。',
        pinned: false,
        remindEnabled: true,
        remindOffsets: [7, 1, 0],
        remindTime: '08:30',
        remindDuringSpan: false,
        remindEmail: '',
      }
    },
  },
]
