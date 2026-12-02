import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import {
  Bell,
  Calendar,
  CalendarRange,
  Clock3,
  Loader2,
  LogIn,
  Pin,
  Sparkles,
  X,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/field'
import { Segmented } from '@/components/ui/segmented'
import { cn } from '@/lib/utils'
import {
  addDaysYmd,
  buildUpcomingLunarSolarDates,
  formatLunarLabel,
  formatYmd,
  LUNAR_DAY_OPTIONS,
  LUNAR_MONTH_OPTIONS,
  prepareCountdownPayload,
  solarYmdToLunarDisplay,
} from './engine'
import {
  COLOR_SWATCHES,
  COUNTDOWN_CATEGORIES,
  COUNTDOWN_PRESETS,
  ICON_SWATCHES,
  REMIND_OFFSET_OPTIONS,
  REPEAT_RULE_LABELS,
  type CalendarType,
  type CountdownCategory,
  type CountdownItem,
  type CountdownMode,
  type RepeatRule,
} from './types'

const inputCls =
  'border-border bg-card-solid/75 focus:border-primary/60 focus:ring-primary/20 h-10 w-full rounded-xl border px-3 text-sm outline-none transition-all focus:ring-2'

const DURATION_QUICK = [
  { days: 1, label: '单日 (1天)' },
  { days: 2, label: '2 天' },
  { days: 3, label: '3 天（如高考）' },
  { days: 5, label: '5 天' },
  { days: 7, label: '7 天（长假）' },
]

interface Props {
  open: boolean
  editingItem: CountdownItem | null
  isLoggedIn: boolean
  userEmail?: string
  saving: boolean
  onClose: () => void
  onRequestLogin: () => void
  onSubmit: (payload: Omit<CountdownItem, 'id' | 'createdAt' | 'updatedAt'>) => Promise<void>
}

/** 新建 / 编辑倒数日与纪念日弹窗（支持持续天数、公历/农历与多节点邮件提醒） */
export function CountdownEditorModal({
  open,
  editingItem,
  isLoggedIn,
  userEmail,
  saving,
  onClose,
  onRequestLogin,
  onSubmit,
}: Props) {
  const [title, setTitle] = useState('')
  const [mode, setMode] = useState<CountdownMode>('countdown')
  const [calendar, setCalendar] = useState<CalendarType>('solar')
  const [startDate, setStartDate] = useState(() => formatYmd(new Date()))
  const [showTime, setShowTime] = useState(false)
  const [startTime, setStartTime] = useState('09:00')
  const [durationDays, setDurationDays] = useState(1)
  const [repeatRule, setRepeatRule] = useState<RepeatRule>('none')

  // 农历月日
  const [lunarMonth, setLunarMonth] = useState(1)
  const [lunarDay, setLunarDay] = useState(1)
  const [lunarLeap, setLunarLeap] = useState(false)

  // 外观与备注
  const [category, setCategory] = useState<CountdownCategory>('life')
  const [color, setColor] = useState('#6366f1')
  const [icon, setIcon] = useState('📅')
  const [note, setNote] = useState('')
  const [pinned, setPinned] = useState(false)

  // 邮件定时提醒
  const [remindEnabled, setRemindEnabled] = useState(false)
  const [remindOffsets, setRemindOffsets] = useState<number[]>([7, 1, 0])
  const [remindTime, setRemindTime] = useState('08:30')
  const [remindDuringSpan, setRemindDuringSpan] = useState(true)
  const [remindEmail, setRemindEmail] = useState('')

  useEffect(() => {
    if (!open) return
    document.body.style.overflow = 'hidden'
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => {
      document.body.style.overflow = ''
      window.removeEventListener('keydown', onKey)
    }
  }, [open, onClose])

  useEffect(() => {
    if (!open) return
    if (editingItem) {
      setTitle(editingItem.title)
      setMode(editingItem.mode)
      setCalendar(editingItem.calendar)
      setStartDate(editingItem.startDate)
      setShowTime(editingItem.showTime)
      setStartTime(editingItem.startTime || '09:00')
      setDurationDays(editingItem.durationDays || 1)
      setRepeatRule(editingItem.repeatRule)
      setLunarMonth(editingItem.lunar?.month || 1)
      setLunarDay(editingItem.lunar?.day || 1)
      setLunarLeap(Boolean(editingItem.lunar?.isLeap))
      setCategory(editingItem.category)
      setColor(editingItem.color || '#6366f1')
      setIcon(editingItem.icon || '📅')
      setNote(editingItem.note || '')
      setPinned(editingItem.pinned)
      setRemindEnabled(editingItem.remindEnabled)
      setRemindOffsets(editingItem.remindOffsets?.length ? editingItem.remindOffsets : [1, 0])
      setRemindTime(editingItem.remindTime || '08:30')
      setRemindDuringSpan(editingItem.remindDuringSpan)
      setRemindEmail(editingItem.remindEmail || '')
    } else {
      const nextWeek = addDaysYmd(formatYmd(new Date()), 7)
      setTitle('')
      setMode('countdown')
      setCalendar('solar')
      setStartDate(nextWeek)
      setShowTime(false)
      setStartTime('09:00')
      setDurationDays(1)
      setRepeatRule('none')
      setLunarMonth(1)
      setLunarDay(1)
      setLunarLeap(false)
      setCategory('life')
      setColor('#6366f1')
      setIcon('📅')
      setNote('')
      setPinned(false)
      setRemindEnabled(isLoggedIn)
      setRemindOffsets([7, 1, 0])
      setRemindTime('08:30')
      setRemindDuringSpan(true)
      setRemindEmail('')
    }
  }, [open, editingItem, isLoggedIn])

  /** 应用一键模板到当前表单 */
  const applyPreset = (presetKey: string) => {
    const found = COUNTDOWN_PRESETS.find((p) => p.key === presetKey)
    if (!found) return
    const p = found.build(new Date())
    setTitle(p.title)
    setMode(p.mode)
    setCalendar(p.calendar)
    setStartDate(p.startDate)
    setShowTime(p.showTime)
    setStartTime(p.startTime)
    setDurationDays(p.durationDays)
    setRepeatRule(p.repeatRule)
    if (p.lunar) {
      setLunarMonth(p.lunar.month)
      setLunarDay(p.lunar.day)
      setLunarLeap(Boolean(p.lunar.isLeap))
    }
    setCategory(p.category)
    setColor(p.color)
    setIcon(p.icon)
    setNote(p.note)
    setPinned(p.pinned)
    setRemindEnabled(isLoggedIn ? p.remindEnabled : false)
    setRemindOffsets(p.remindOffsets)
    setRemindTime(p.remindTime)
    setRemindDuringSpan(p.remindDuringSpan)
  }

  // 实时日期周期预览
  const spanPreview = useMemo(() => {
    const safeDays = Math.max(1, Math.min(365, Math.round(durationDays) || 1))
    if (calendar === 'lunar') {
      const label = formatLunarLabel(lunarMonth, lunarDay, lunarLeap)
      const upcoming = buildUpcomingLunarSolarDates({
        month: lunarMonth,
        day: lunarDay,
        isLeap: lunarLeap,
        label,
      })
      const todayYmd = formatYmd(new Date())
      const nextStart =
        upcoming.find((s) => addDaysYmd(s, safeDays - 1) >= todayYmd) || upcoming[0] || startDate
      const endYmd = addDaysYmd(nextStart, safeDays - 1)
      return {
        primary: safeDays > 1 ? `${nextStart} 至 ${endYmd}（共持续 ${safeDays} 天）` : nextStart,
        secondary: `农历 ${label}${repeatRule === 'yearly' ? ' · 每年按农历自动换算' : ''}`,
      }
    }
    const endYmd = addDaysYmd(startDate, safeDays - 1)
    return {
      primary: safeDays > 1 ? `${startDate} 至 ${endYmd}（共持续 ${safeDays} 天）` : startDate,
      secondary: solarYmdToLunarDisplay(startDate),
    }
  }, [calendar, startDate, durationDays, lunarMonth, lunarDay, lunarLeap, repeatRule])

  const toggleOffset = (days: number) => {
    setRemindOffsets((prev) =>
      prev.includes(days) ? prev.filter((d) => d !== days) : [...prev, days].sort((a, b) => b - a),
    )
  }

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    if (!title.trim()) return

    const prepared = prepareCountdownPayload({
      title: title.trim(),
      mode,
      calendar,
      startDate,
      startTime,
      showTime,
      durationDays: Math.max(1, Math.min(365, Math.round(durationDays) || 1)),
      repeatRule: calendar === 'lunar' ? 'yearly' : repeatRule,
      lunar:
        calendar === 'lunar'
          ? {
              month: lunarMonth,
              day: lunarDay,
              isLeap: lunarLeap,
              label: formatLunarLabel(lunarMonth, lunarDay, lunarLeap),
            }
          : null,
      upcomingSolarDates: [],
      category,
      color,
      icon,
      note: note.trim(),
      pinned,
      remindEnabled: isLoggedIn ? remindEnabled : false,
      remindOffsets: remindOffsets.length > 0 ? remindOffsets : [0],
      remindTime,
      remindDuringSpan,
      remindEmail: remindEmail.trim(),
    })

    await onSubmit(prepared)
  }

  return (
    <AnimatePresence>
      {open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={onClose}
            className="fixed inset-0 bg-black/50 backdrop-blur-sm"
          />

          <motion.div
            role="dialog"
            aria-modal="true"
            initial={{ opacity: 0, scale: 0.96, y: 12 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 12 }}
            transition={{ type: 'spring', stiffness: 420, damping: 32 }}
            className="glass bg-card-solid/95 relative z-10 max-h-[90dvh] w-full max-w-2xl overflow-y-auto rounded-2xl border shadow-2xl"
          >
            {/* 头部 */}
            <div className="sticky top-0 z-10 flex items-center justify-between border-b bg-card-solid/95 px-5 py-4 backdrop-blur-md">
              <div className="flex items-center gap-2.5">
                <span
                  className="flex size-9 items-center justify-center rounded-xl text-lg text-white shadow-sm"
                  style={{ background: color }}
                >
                  {icon}
                </span>
                <div>
                  <h2 className="text-base font-bold">
                    {editingItem ? '编辑倒数日 / 纪念日' : '新建倒数日 / 纪念日'}
                  </h2>
                  <p className="text-muted-foreground text-xs">
                    支持多日持续跨度（如高考 3 天）、公历/农历双历法与多节点邮件提醒
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="text-muted-foreground hover:text-foreground hover:bg-foreground/[0.06] flex size-8 items-center justify-center rounded-lg"
                aria-label="关闭"
              >
                <X className="size-4" />
              </button>
            </div>

            <form onSubmit={handleSubmit} className="space-y-5 p-5">
              {/* 新建态：快捷模板条 */}
              {!editingItem && (
                <div className="space-y-1.5">
                  <div className="text-muted-foreground flex items-center gap-1.5 text-xs font-medium">
                    <Sparkles className="text-primary size-3.5" />
                    一键套用常用模板：
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {COUNTDOWN_PRESETS.map((p) => (
                      <button
                        key={p.key}
                        type="button"
                        onClick={() => applyPreset(p.key)}
                        className="border-border/80 bg-foreground/[0.03] hover:border-primary/60 hover:text-primary rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors"
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* 标题 + 模式 */}
              <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-[1fr_auto]">
                <div className="space-y-1.5">
                  <label className="text-muted-foreground text-xs font-medium">日程名称 *</label>
                  <input
                    type="text"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    maxLength={60}
                    className={inputCls}
                    placeholder="例如：2027 年全国高考、妈妈农历生日、域名续费…"
                    required
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="text-muted-foreground text-xs font-medium">计时模式</label>
                  <Segmented
                    value={mode}
                    onChange={(v) => {
                      const next = v as CountdownMode
                      setMode(next)
                      if (next === 'anniversary' && repeatRule === 'none') {
                        setRepeatRule('yearly')
                      }
                    }}
                    options={[
                      { value: 'countdown', label: '倒数日' },
                      { value: 'anniversary', label: '纪念日累计' },
                    ]}
                  />
                </div>
              </div>

              {/* 历法 + 开始日期 + 持续天数（核心功能） */}
              <div className="bg-foreground/[0.025] space-y-4 rounded-2xl border p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 text-xs font-semibold">
                    <Calendar className="text-primary size-4" />
                    日期与持续跨度设置
                  </span>
                  <Segmented
                    size="sm"
                    value={calendar}
                    onChange={(v) => {
                      const next = v as CalendarType
                      setCalendar(next)
                      if (next === 'lunar') setRepeatRule('yearly')
                    }}
                    options={[
                      { value: 'solar', label: '公历' },
                      { value: 'lunar', label: '农历（阴历）' },
                    ]}
                  />
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {calendar === 'solar' ? (
                    <div className="space-y-1.5">
                      <label className="text-muted-foreground text-xs font-medium">
                        {mode === 'anniversary' ? '起始纪念日期' : '开始日期'}
                      </label>
                      <input
                        type="date"
                        value={startDate}
                        onChange={(e) => setStartDate(e.target.value)}
                        className={inputCls}
                        required
                      />
                    </div>
                  ) : (
                    <div className="space-y-1.5">
                      <label className="text-muted-foreground text-xs font-medium">农历月 / 日</label>
                      <div className="flex items-center gap-2">
                        <select
                          value={lunarMonth}
                          onChange={(e) => setLunarMonth(Number(e.target.value))}
                          className={cn(inputCls, 'flex-1')}
                        >
                          {LUNAR_MONTH_OPTIONS.map((m) => (
                            <option key={m.value} value={m.value}>
                              {m.label}
                            </option>
                          ))}
                        </select>
                        <select
                          value={lunarDay}
                          onChange={(e) => setLunarDay(Number(e.target.value))}
                          className={cn(inputCls, 'flex-1')}
                        >
                          {LUNAR_DAY_OPTIONS.map((d) => (
                            <option key={d.value} value={d.value}>
                              {d.label}
                            </option>
                          ))}
                        </select>
                        <label className="text-muted-foreground flex shrink-0 items-center gap-1 text-xs">
                          <input
                            type="checkbox"
                            checked={lunarLeap}
                            onChange={(e) => setLunarLeap(e.target.checked)}
                            className="accent-primary size-3.5"
                          />
                          闰月
                        </label>
                      </div>
                    </div>
                  )}

                  {/* 重复周期 */}
                  <div className="space-y-1.5">
                    <label className="text-muted-foreground text-xs font-medium">循环重复规则</label>
                    <select
                      value={calendar === 'lunar' ? 'yearly' : repeatRule}
                      disabled={calendar === 'lunar'}
                      onChange={(e) => setRepeatRule(e.target.value as RepeatRule)}
                      className={cn(inputCls, calendar === 'lunar' && 'opacity-70')}
                    >
                      {(Object.keys(REPEAT_RULE_LABELS) as RepeatRule[]).map((rk) => (
                        <option key={rk} value={rk}>
                          {REPEAT_RULE_LABELS[rk]}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {/* 持续天数设置 */}
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                      <CalendarRange className="text-primary size-3.5" />
                      持续天数（多日事件进行中自动展示第 X / N 天进度）
                    </label>
                    <div className="flex items-center gap-1.5">
                      <input
                        type="number"
                        min={1}
                        max={365}
                        value={durationDays}
                        onChange={(e) =>
                          setDurationDays(Math.max(1, Math.min(365, Number(e.target.value) || 1)))
                        }
                        className="border-border bg-card-solid h-8 w-20 rounded-lg border px-2 text-center font-mono text-xs font-semibold outline-none focus:border-primary"
                      />
                      <span className="text-muted-foreground text-xs">天</span>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {DURATION_QUICK.map((q) => (
                      <button
                        key={q.days}
                        type="button"
                        onClick={() => setDurationDays(q.days)}
                        className={cn(
                          'rounded-lg border px-2.5 py-1 text-xs transition-colors',
                          durationDays === q.days
                            ? 'border-primary bg-primary/15 text-primary font-semibold'
                            : 'border-border/70 text-muted-foreground hover:text-foreground',
                        )}
                      >
                        {q.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* 精确起始时刻 + 周期预览 */}
                <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-3">
                  <div className="flex items-center gap-2.5">
                    <Switch checked={showTime} onChange={setShowTime} label="精确到起始时刻" />
                    <span className="text-xs text-muted-foreground">精确到时刻</span>
                    {showTime && (
                      <input
                        type="time"
                        value={startTime}
                        onChange={(e) => setStartTime(e.target.value)}
                        className="border-border bg-card-solid h-8 rounded-lg border px-2 font-mono text-xs outline-none"
                      />
                    )}
                  </div>
                  <div className="text-right text-xs">
                    <div className="font-mono font-semibold text-foreground">{spanPreview.primary}</div>
                    {spanPreview.secondary && (
                      <div className="text-muted-foreground text-[11px]">{spanPreview.secondary}</div>
                    )}
                  </div>
                </div>
              </div>

              {/* 分类、图标与配色 */}
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <label className="text-muted-foreground text-xs font-medium">事件分类</label>
                  <div className="grid grid-cols-3 gap-1.5">
                    {COUNTDOWN_CATEGORIES.map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => {
                          setCategory(c.id)
                          if (!editingItem) {
                            setColor(c.color)
                            setIcon(c.emoji)
                          }
                        }}
                        className={cn(
                          'flex items-center justify-center gap-1 rounded-xl border py-2 text-xs transition-colors',
                          category === c.id
                            ? 'border-primary bg-primary/12 text-primary font-semibold'
                            : 'border-border/70 text-muted-foreground hover:text-foreground',
                        )}
                      >
                        <span>{c.emoji}</span>
                        <span>{c.label}</span>
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-2.5">
                  <div className="space-y-1.5">
                    <label className="text-muted-foreground text-xs font-medium">卡片配色</label>
                    <div className="flex flex-wrap gap-2">
                      {COLOR_SWATCHES.map((sw) => (
                        <button
                          key={sw}
                          type="button"
                          onClick={() => setColor(sw)}
                          className={cn(
                            'size-6 rounded-full transition-transform hover:scale-110',
                            color === sw && 'ring-primary ring-offset-background ring-2 ring-offset-2',
                          )}
                          style={{ background: sw }}
                        />
                      ))}
                    </div>
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-muted-foreground text-xs font-medium">图标</label>
                    <div className="flex flex-wrap gap-1.5">
                      {ICON_SWATCHES.map((em) => (
                        <button
                          key={em}
                          type="button"
                          onClick={() => setIcon(em)}
                          className={cn(
                            'flex size-7 items-center justify-center rounded-lg border text-sm transition-colors',
                            icon === em
                              ? 'border-primary bg-primary/15'
                              : 'border-border/60 hover:bg-foreground/[0.05]',
                          )}
                        >
                          {em}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              </div>

              {/* 备注 + 置顶 */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <label className="text-muted-foreground text-xs font-medium">备注 / 待办备忘（选填）</label>
                  <label className="flex cursor-pointer items-center gap-2 text-xs font-medium">
                    <Pin className={cn('size-3.5', pinned ? 'text-primary' : 'text-muted-foreground')} />
                    <span>置顶到顶部焦点大屏</span>
                    <Switch checked={pinned} onChange={setPinned} label="置顶" />
                  </label>
                </div>
                <textarea
                  rows={2}
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  maxLength={300}
                  placeholder="例如：考前需携带的材料、续费网址、祝福寄语等（会在提醒邮件中一并展示）"
                  className="border-border bg-card-solid/75 focus:border-primary/60 w-full resize-none rounded-xl border p-3 text-sm outline-none"
                />
              </div>

              {/* 邮箱定时提醒配置区 */}
              <div className="bg-foreground/[0.025] space-y-3.5 rounded-2xl border p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Bell className="text-primary size-4" />
                    <div>
                      <div className="text-xs font-semibold">邮箱自动定时提醒</div>
                      <div className="text-muted-foreground text-[11px]">
                        服务端定时扫描并推送提醒邮件，支持多节点提前通知
                      </div>
                    </div>
                  </div>
                  {isLoggedIn ? (
                    <Switch checked={remindEnabled} onChange={setRemindEnabled} label="开启邮箱提醒" />
                  ) : (
                    <Button type="button" variant="outline" size="sm" onClick={onRequestLogin} className="h-8 text-xs">
                      <LogIn className="size-3.5" />
                      登录后开启邮件提醒
                    </Button>
                  )}
                </div>

                {isLoggedIn && remindEnabled && (
                  <div className="space-y-3 border-t pt-3">
                    <div className="space-y-1.5">
                      <label className="text-muted-foreground text-xs font-medium">提前提醒节点（可多选）</label>
                      <div className="flex flex-wrap gap-1.5">
                        {REMIND_OFFSET_OPTIONS.map((opt) => {
                          const active = remindOffsets.includes(opt.days)
                          return (
                            <button
                              key={opt.days}
                              type="button"
                              onClick={() => toggleOffset(opt.days)}
                              className={cn(
                                'rounded-lg border px-2.5 py-1 text-xs transition-colors',
                                active
                                  ? 'border-primary bg-primary/15 text-primary font-semibold'
                                  : 'border-border/70 text-muted-foreground hover:text-foreground',
                              )}
                            >
                              {opt.label}
                            </button>
                          )
                        })}
                      </div>
                    </div>

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div className="space-y-1.5">
                        <label className="text-muted-foreground flex items-center gap-1 text-xs font-medium">
                          <Clock3 className="size-3.5" />
                          发送提醒时刻
                        </label>
                        <input
                          type="time"
                          value={remindTime}
                          onChange={(e) => setRemindTime(e.target.value)}
                          className={inputCls}
                        />
                      </div>
                      <div className="space-y-1.5">
                        <label className="text-muted-foreground text-xs font-medium">
                          接收邮箱（留空默认发往当前账号）
                        </label>
                        <input
                          type="email"
                          value={remindEmail}
                          onChange={(e) => setRemindEmail(e.target.value)}
                          placeholder={userEmail || 'name@example.com'}
                          className={inputCls}
                        />
                      </div>
                    </div>

                    {durationDays > 1 && (
                      <div className="flex items-center justify-between rounded-xl bg-indigo-500/10 px-3 py-2.5 text-xs text-indigo-700 dark:text-indigo-300">
                        <span>
                          多日持续事件专属：在持续的 <strong>{durationDays} 天</strong> 内，每天 {remindTime}{' '}
                          推送「进行中 · 第 X / {durationDays} 天」提醒
                        </span>
                        <Switch
                          checked={remindDuringSpan}
                          onChange={setRemindDuringSpan}
                          label="持续期间每日提醒"
                        />
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* 底部按钮 */}
              <div className="flex items-center justify-end gap-2.5 border-t pt-4">
                <Button type="button" variant="ghost" onClick={onClose}>
                  取消
                </Button>
                <Button type="submit" variant="primary" disabled={saving || !title.trim()}>
                  {saving && <Loader2 className="animate-spin" />}
                  {editingItem ? '保存修改' : '创建倒数日'}
                </Button>
              </div>
            </form>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  )
}
