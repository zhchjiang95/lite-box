import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toPng } from 'html-to-image'
import {
  Bell,
  BellOff,
  CalendarDays,
  CalendarPlus,
  CalendarRange,
  Cloud,
  CloudUpload,
  Download,
  Edit3,
  HardDrive,
  ImageDown,
  Loader2,
  LogIn,
  Pin,
  Plus,
  Repeat,
  Search,
  Send,
  Sparkles,
  Trash2,
  Trophy,
  Upload,
} from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Segmented } from '@/components/ui/segmented'
import { downloadBlob } from '@/lib/file'
import { cn } from '@/lib/utils'
import { useAuth } from '@/stores/auth'
import { CountdownEditorModal } from './CountdownEditorModal'
import {
  buildCountdownIcs,
  clearLocalCountdowns,
  createCloudCountdown,
  deleteCloudCountdown,
  fetchCloudCountdowns,
  importCloudCountdowns,
  loadLocalCountdowns,
  prepareCountdownPayload,
  saveLocalCountdowns,
  sendCountdownTestEmail,
  sortCountdowns,
  updateCloudCountdown,
} from './engine'
import {
  CATEGORY_META_MAP,
  COUNTDOWN_CATEGORIES,
  COUNTDOWN_PRESETS,
  REPEAT_RULE_LABELS,
  type CountdownCategory,
  type CountdownItem,
} from './types'

type StatusFilter = 'all' | 'ongoing' | 'upcoming' | 'anniversary' | 'past'

const pad2 = (n: number) => String(n).padStart(2, '0')

/** 倒数日与纪念日主工作台 */
export default function CountdownDaysTool() {
  const authInitialized = useAuth((s) => s.initialized)
  const authAvailable = useAuth((s) => s.available)
  const authUser = useAuth((s) => s.user)
  const openAuthModal = useAuth((s) => s.openModal)

  const isCloudMode = Boolean(authAvailable && authUser)

  const [items, setItems] = useState<CountdownItem[]>([])
  const [localPendingSync, setLocalPendingSync] = useState<CountdownItem[]>([])
  const [mailConfigured, setMailConfigured] = useState(true)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [syncingLocal, setSyncingLocal] = useState(false)
  const [testingId, setTestingId] = useState<string | null>(null)
  const [exportingPoster, setExportingPoster] = useState(false)

  // 实时秒级时钟（驱动大屏倒计时跳动）
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const t = window.setInterval(() => setNow(new Date()), 1000)
    return () => window.clearInterval(t)
  }, [])

  // 筛选与焦点卡片
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all')
  const [catFilter, setCatFilter] = useState<CountdownCategory | 'all'>('all')
  const [query, setQuery] = useState('')
  const [focusedId, setFocusedId] = useState<string | null>(null)

  // 编辑弹窗
  const [modalOpen, setModalOpen] = useState(false)
  const [editingItem, setEditingItem] = useState<CountdownItem | null>(null)

  const posterRef = useRef<HTMLDivElement | null>(null)
  const importInputRef = useRef<HTMLInputElement | null>(null)

  // 根据登录态加载云端 SQLite 或本地 localStorage 数据
  const loadItems = useCallback(async () => {
    if (!authInitialized && authAvailable) return
    setLoading(true)
    try {
      if (isCloudMode) {
        const res = await fetchCloudCountdowns()
        setItems(res.items || [])
        setMailConfigured(Boolean(res.mailConfigured))
        const localLeft = loadLocalCountdowns()
        setLocalPendingSync(localLeft)
      } else {
        setItems(loadLocalCountdowns())
        setLocalPendingSync([])
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '加载倒数日失败，已回退到本地数据')
      setItems(loadLocalCountdowns())
    } finally {
      setLoading(false)
    }
  }, [authInitialized, authAvailable, isCloudMode])

  useEffect(() => {
    void loadItems()
  }, [loadItems])

  // 计算排序与统计
  const sorted = useMemo(() => sortCountdowns(items, now), [items, now])

  const counts = useMemo(() => {
    let ongoing = 0
    let upcoming = 0
    let anniversary = 0
    let past = 0
    for (const { item, computed } of sorted) {
      if (computed.phase === 'ongoing') ongoing++
      else if (item.mode === 'anniversary') anniversary++
      else if (computed.phase === 'upcoming') upcoming++
      else past++
    }
    return { all: sorted.length, ongoing, upcoming, anniversary, past }
  }, [sorted])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return sorted.filter(({ item, computed }) => {
      if (catFilter !== 'all' && item.category !== catFilter) return false
      if (statusFilter === 'ongoing' && computed.phase !== 'ongoing') return false
      if (statusFilter === 'upcoming' && !(item.mode === 'countdown' && computed.phase === 'upcoming')) return false
      if (statusFilter === 'anniversary' && item.mode !== 'anniversary') return false
      if (statusFilter === 'past' && !(item.mode === 'countdown' && computed.phase === 'past')) return false
      if (q) {
        const hay = `${item.title} ${item.note} ${computed.startYmd} ${computed.lunarDisplay}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
  }, [sorted, catFilter, statusFilter, query])

  // 顶部焦点大屏展示项（手动选中 > 首个置顶/进行中/最临近）
  const heroEntry = useMemo(() => {
    if (sorted.length === 0) return null
    if (focusedId) {
      const hit = sorted.find((e) => e.item.id === focusedId)
      if (hit) return hit
    }
    return sorted[0]
  }, [sorted, focusedId])

  // 新增或更新
  const handleSaveItem = async (payload: Omit<CountdownItem, 'id' | 'createdAt' | 'updatedAt'>) => {
    setSaving(true)
    try {
      if (isCloudMode) {
        if (editingItem) {
          const res = await updateCloudCountdown(editingItem.id, payload)
          setItems((prev) => prev.map((it) => (it.id === editingItem.id ? res.item : it)))
          toast.success('倒数日已更新并同步至云端')
        } else {
          const res = await createCloudCountdown(payload)
          setItems((prev) => [res.item, ...prev])
          setFocusedId(res.item.id)
          toast.success(
            res.item.remindEnabled ? '已创建倒数日并开启定时邮件提醒' : '已创建并同步至云端',
          )
        }
      } else {
        const ts = Date.now()
        if (editingItem) {
          const updated: CountdownItem = { ...editingItem, ...payload, updatedAt: ts }
          setItems((prev) => {
            const next = prev.map((it) => (it.id === editingItem.id ? updated : it))
            saveLocalCountdowns(next)
            return next
          })
          toast.success('倒数日已更新')
        } else {
          const created: CountdownItem = {
            ...payload,
            id: `local-${ts}-${Math.random().toString(36).slice(2, 7)}`,
            createdAt: ts,
            updatedAt: ts,
          }
          setItems((prev) => {
            const next = [created, ...prev]
            saveLocalCountdowns(next)
            return next
          })
          setFocusedId(created.id)
          toast.success('已创建倒数日（保存于当前浏览器）')
        }
      }
      setModalOpen(false)
      setEditingItem(null)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存失败')
    } finally {
      setSaving(false)
    }
  }

  /** 一键添加预设模板 */
  const handleQuickAddPreset = async (presetKey: string) => {
    const preset = COUNTDOWN_PRESETS.find((p) => p.key === presetKey)
    if (!preset) return
    const raw = preset.build(new Date())
    const prepared = prepareCountdownPayload({
      ...raw,
      upcomingSolarDates: [],
      remindEnabled: isCloudMode ? raw.remindEnabled : false,
    })
    await handleSaveItem(prepared)
  }

  /** 切换置顶 */
  const handleTogglePin = async (item: CountdownItem) => {
    const nextPinned = !item.pinned
    try {
      if (isCloudMode) {
        const res = await updateCloudCountdown(item.id, { pinned: nextPinned })
        setItems((prev) => prev.map((it) => (it.id === item.id ? res.item : it)))
      } else {
        setItems((prev) => {
          const next = prev.map((it) => (it.id === item.id ? { ...it, pinned: nextPinned, updatedAt: Date.now() } : it))
          saveLocalCountdowns(next)
          return next
        })
      }
      if (nextPinned) setFocusedId(item.id)
      toast.success(nextPinned ? '已置顶到顶部焦点大屏' : '已取消置顶')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '更新失败')
    }
  }

  /** 快捷切换单条邮件提醒开关 */
  const handleToggleRemind = async (item: CountdownItem) => {
    if (!isCloudMode) {
      toast.info('请先登录账号，即可开启自动邮件定时提醒')
      openAuthModal('login')
      return
    }
    const nextEnabled = !item.remindEnabled
    try {
      const res = await updateCloudCountdown(item.id, { remindEnabled: nextEnabled })
      setItems((prev) => prev.map((it) => (it.id === item.id ? res.item : it)))
      toast.success(nextEnabled ? '已开启该倒数日的邮箱定时提醒' : '已关闭该倒数日的邮箱提醒')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '切换失败')
    }
  }

  /** 删除条目 */
  const handleDelete = async (item: CountdownItem) => {
    if (!window.confirm(`确认删除倒数日「${item.title}」吗？`)) return
    try {
      if (isCloudMode) {
        await deleteCloudCountdown(item.id)
        setItems((prev) => prev.filter((it) => it.id !== item.id))
      } else {
        setItems((prev) => {
          const next = prev.filter((it) => it.id !== item.id)
          saveLocalCountdowns(next)
          return next
        })
      }
      if (focusedId === item.id) setFocusedId(null)
      toast.success('已删除')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '删除失败')
    }
  }

  /** 发送单条测试提醒邮件 */
  const handleTestRemindMail = async (item: CountdownItem) => {
    if (!isCloudMode) {
      openAuthModal('login')
      return
    }
    setTestingId(item.id)
    try {
      const res = await sendCountdownTestEmail(item.id)
      toast.success(res.message)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '测试邮件发送失败')
    } finally {
      setTestingId(null)
    }
  }

  /** 将本地旧数据一键同步到云端 */
  const handleSyncLocalToCloud = async () => {
    if (!isCloudMode || localPendingSync.length === 0) return
    setSyncingLocal(true)
    try {
      const prepared = localPendingSync.map((it) => ({
        ...it,
        ...prepareCountdownPayload(it),
      }))
      const res = await importCloudCountdowns(prepared)
      clearLocalCountdowns()
      setLocalPendingSync([])
      setItems((prev) => [...res.items, ...prev])
      toast.success(`已将本地 ${res.importedCount} 条倒数日同步至云端账号`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '同步失败')
    } finally {
      setSyncingLocal(false)
    }
  }

  /** 导出标准 .ics 日历文件（支持单个或全部） */
  const handleExportIcs = (targetList: CountdownItem[], filename: string) => {
    if (targetList.length === 0) {
      toast.error('暂无可导出的倒数日')
      return
    }
    const content = buildCountdownIcs(targetList, now)
    downloadBlob(new Blob([content], { type: 'text/calendar;charset=utf-8' }), filename)
    toast.success(`已导出 ${filename}，可直接导入系统日历 / iPhone / Outlook`)
  }

  /** 导出高清分享海报 PNG */
  const handleExportPoster = async () => {
    if (!posterRef.current || !heroEntry) return
    setExportingPoster(true)
    try {
      const dataUrl = await toPng(posterRef.current, {
        pixelRatio: 2,
        cacheBust: true,
        filter: (node) => !(node instanceof HTMLElement && node.dataset.posterIgnore === 'true'),
      })
      const res = await fetch(dataUrl)
      const blob = await res.blob()
      downloadBlob(blob, `倒数日-${heroEntry.item.title.replace(/[\\/:*?"<>|]/g, '_')}.png`)
      toast.success('高清倒数日海报已保存')
    } catch {
      toast.error('海报生成失败，请重试')
    } finally {
      setExportingPoster(false)
    }
  }

  /** 导出 JSON 备份 */
  const handleExportJson = () => {
    if (items.length === 0) {
      toast.error('当前没有可备份的倒数日')
      return
    }
    const blob = new Blob([JSON.stringify({ version: 1, exportedAt: new Date().toISOString(), items }, null, 2)], {
      type: 'application/json;charset=utf-8',
    })
    downloadBlob(blob, `litebox-countdowns-${new Date().toISOString().slice(0, 10)}.json`)
    toast.success(`已导出 ${items.length} 条倒数日备份`)
  }

  /** 导入 JSON 备份 */
  const handleImportJson = async (file: File | null) => {
    if (!file) return
    try {
      const raw = JSON.parse(await file.text())
      const list = Array.isArray(raw) ? raw : Array.isArray(raw?.items) ? raw.items : []
      if (list.length === 0) throw new Error('文件中未找到有效的倒数日数据')
      if (isCloudMode) {
        const res = await importCloudCountdowns(list)
        setItems((prev) => [...res.items, ...prev])
        toast.success(`已导入 ${res.importedCount} 条倒数日至云端`)
      } else {
        const ts = Date.now()
        const imported: CountdownItem[] = list.map((rawItem: Partial<CountdownItem>, i: number) => ({
          ...prepareCountdownPayload({
            title: String(rawItem.title || '未命名倒数日'),
            mode: rawItem.mode === 'anniversary' ? 'anniversary' : 'countdown',
            calendar: rawItem.calendar === 'lunar' ? 'lunar' : 'solar',
            startDate: String(rawItem.startDate || new Date().toISOString().slice(0, 10)),
            startTime: String(rawItem.startTime || '09:00'),
            showTime: Boolean(rawItem.showTime),
            durationDays: Math.max(1, Number(rawItem.durationDays || 1)),
            repeatRule: rawItem.repeatRule || 'none',
            lunar: rawItem.lunar || null,
            upcomingSolarDates: rawItem.upcomingSolarDates || [],
            category: rawItem.category || 'life',
            color: rawItem.color || '#6366f1',
            icon: rawItem.icon || '📅',
            note: rawItem.note || '',
            pinned: Boolean(rawItem.pinned),
            remindEnabled: false,
            remindOffsets: rawItem.remindOffsets || [1, 0],
            remindTime: rawItem.remindTime || '08:30',
            remindDuringSpan: Boolean(rawItem.remindDuringSpan),
            remindEmail: '',
          }),
          id: `local-${ts}-${i}`,
          createdAt: ts,
          updatedAt: ts,
        }))
        setItems((prev) => {
          const next = [...imported, ...prev]
          saveLocalCountdowns(next)
          return next
        })
        toast.success(`已导入 ${imported.length} 条倒数日至本地`)
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '导入失败，请检查 JSON 文件格式')
    }
  }

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-5 pb-12">
      {/* ==================== 顶部同步状态与操作栏 ==================== */}
      <section className="glass flex flex-wrap items-center justify-between gap-3 rounded-2xl border px-4 py-3">
        <div className="flex flex-wrap items-center gap-2.5 text-xs">
          {isCloudMode ? (
            <span className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500/12 px-2.5 py-1 font-medium text-emerald-700 dark:text-emerald-400">
              <Cloud className="size-3.5" />
              云端已同步（{authUser?.nickname}）· {mailConfigured ? '邮箱定时提醒就绪' : '发信待配置'}
            </span>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <span className="bg-foreground/[0.06] text-muted-foreground inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 font-medium">
                <HardDrive className="size-3.5" />
                当前为浏览器本地模式
              </span>
              {authAvailable && (
                <button
                  type="button"
                  onClick={() => openAuthModal('login')}
                  className="text-primary inline-flex items-center gap-1 font-medium hover:underline"
                >
                  <LogIn className="size-3.5" />
                  登录开启跨端同步与邮箱提醒
                </button>
              )}
            </div>
          )}

          {isCloudMode && localPendingSync.length > 0 && (
            <Button
              variant="outline"
              size="sm"
              disabled={syncingLocal}
              onClick={handleSyncLocalToCloud}
              className="h-7 border-primary/40 text-xs text-primary"
            >
              {syncingLocal ? <Loader2 className="animate-spin" /> : <CloudUpload />}
              同步本地 {localPendingSync.length} 条到云端
            </Button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={importInputRef}
            type="file"
            accept=".json,application/json"
            className="hidden"
            onChange={(e) => {
              void handleImportJson(e.target.files?.[0] ?? null)
              e.target.value = ''
            }}
          />
          <Button
            variant="ghost"
            size="sm"
            onClick={() => importInputRef.current?.click()}
            className="h-8 text-xs"
            title="导入 JSON 备份"
          >
            <Upload className="size-3.5" />
            导入
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={handleExportJson}
            disabled={items.length === 0}
            className="h-8 text-xs"
            title="导出 JSON 备份"
          >
            <Download className="size-3.5" />
            备份
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={items.length === 0}
            onClick={() => handleExportIcs(items, '轻匣倒数日.ics')}
            className="h-8 text-xs"
          >
            <CalendarPlus className="size-3.5" />
            导出日历 .ics
          </Button>
          <Button
            variant="primary"
            size="sm"
            onClick={() => {
              setEditingItem(null)
              setModalOpen(true)
            }}
            className="h-8 px-3.5 text-xs"
          >
            <Plus className="size-4" />
            新建倒数日
          </Button>
        </div>
      </section>

      {loading ? (
        <div className="glass flex items-center justify-center gap-2 rounded-2xl border py-20 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" />
          正在加载你的倒数日…
        </div>
      ) : items.length === 0 ? (
        /* ==================== 空状态：精美一键预设模板引导 ==================== */
        <section className="glass space-y-6 rounded-3xl border p-6 sm:p-8">
          <div className="mx-auto max-w-xl text-center">
            <div className="from-primary mx-auto flex size-14 items-center justify-center rounded-2xl bg-gradient-to-br to-cyan-500 text-2xl text-white shadow-lg">
              ⏳
            </div>
            <h2 className="mt-4 text-xl font-bold">开始记录每一个值得期待的日子</h2>
            <p className="text-muted-foreground mt-1.5 text-sm leading-relaxed">
              支持 <strong>持续多日事件</strong>（例如高考 3 天、国庆 7 天自动显示「进行中 · 第 X/N 天」进度）、
              公历/农历双历法、按年/月/周循环、以及提前多节点邮箱自动提醒。
            </p>
            <div className="mt-5 flex justify-center">
              <Button
                variant="primary"
                size="md"
                onClick={() => {
                  setEditingItem(null)
                  setModalOpen(true)
                }}
              >
                <Plus />
                自定义新建一条倒数日
              </Button>
            </div>
          </div>

          <div className="space-y-3 border-t pt-6">
            <div className="text-muted-foreground flex items-center gap-1.5 text-xs font-semibold">
              <Sparkles className="text-primary size-4" />
              或者直接点击下方常用模板，一键添加体验：
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {COUNTDOWN_PRESETS.map((preset) => {
                const preview = preset.build(now)
                return (
                  <button
                    key={preset.key}
                    type="button"
                    disabled={saving}
                    onClick={() => void handleQuickAddPreset(preset.key)}
                    className="group bg-foreground/[0.025] hover:border-primary/50 hover:bg-foreground/[0.05] flex flex-col items-start gap-2 rounded-2xl border p-4 text-left transition-all"
                  >
                    <div className="flex w-full items-center justify-between">
                      <span
                        className="flex size-9 items-center justify-center rounded-xl text-lg text-white shadow-sm"
                        style={{ background: preview.color }}
                      >
                        {preview.icon}
                      </span>
                      {preview.durationDays > 1 && (
                        <span className="bg-primary/12 text-primary rounded-full px-2 py-0.5 text-[11px] font-semibold">
                          持续 {preview.durationDays} 天
                        </span>
                      )}
                    </div>
                    <div className="font-semibold group-hover:text-primary">{preset.label}</div>
                    <p className="text-muted-foreground text-xs leading-relaxed">{preset.desc}</p>
                  </button>
                )
              })}
            </div>
          </div>
        </section>
      ) : (
        <>
          {/* ==================== 顶部置顶焦点 Hero 大屏卡片（支持导出海报） ==================== */}
          {heroEntry && (() => {
            const { item, computed } = heroEntry
            const catMeta = CATEGORY_META_MAP[item.category] || CATEGORY_META_MAP.life
            const bgGradient = `linear-gradient(135deg, ${item.color}, ${catMeta.gradient[1]})`
            const isOngoing = computed.phase === 'ongoing'
            const isAnniv = item.mode === 'anniversary'

            return (
              <section
                ref={posterRef}
                className="relative overflow-hidden rounded-3xl p-6 text-white shadow-xl sm:p-8"
                style={{ background: bgGradient }}
              >
                {/* 柔光装饰 */}
                <div className="pointer-events-none absolute -top-20 -right-16 size-72 rounded-full bg-white/15 blur-3xl" />
                <div className="pointer-events-none absolute -bottom-24 -left-12 size-64 rounded-full bg-black/15 blur-3xl" />

                <div className="relative z-10 flex flex-col justify-between gap-6 lg:flex-row lg:items-center">
                  {/* 左侧信息 */}
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="inline-flex items-center gap-1 rounded-full bg-white/20 px-2.5 py-1 font-medium backdrop-blur-sm">
                        <span>{item.icon}</span>
                        <span>{catMeta.label}</span>
                      </span>
                      {computed.durationDays > 1 && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-black/20 px-2.5 py-1 font-semibold backdrop-blur-sm">
                          <CalendarRange className="size-3.5" />
                          持续 {computed.durationDays} 天
                        </span>
                      )}
                      {isOngoing && (
                        <span className="inline-flex items-center gap-1.5 rounded-full bg-white px-2.5 py-1 font-bold text-slate-900 shadow-sm">
                          <span className="size-2 animate-pulse rounded-full bg-emerald-500" />
                          {computed.durationDays > 1
                            ? `进行中 · 第 ${computed.currentDayIndex} / ${computed.durationDays} 天`
                            : '就是今天'}
                        </span>
                      )}
                      {item.repeatRule !== 'none' && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-white/15 px-2.5 py-1 backdrop-blur-sm">
                          <Repeat className="size-3" />
                          {item.calendar === 'lunar' ? '农历每年' : REPEAT_RULE_LABELS[item.repeatRule]}
                        </span>
                      )}
                    </div>

                    <h2 className="text-2xl font-extrabold tracking-tight sm:text-3xl">{item.title}</h2>

                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-white/90 sm:text-sm">
                      <span className="inline-flex items-center gap-1.5 font-mono">
                        <CalendarDays className="size-4" />
                        {computed.durationDays > 1
                          ? `${computed.startYmd} 至 ${computed.endYmd}`
                          : computed.startYmd}
                        {item.showTime && ` ${item.startTime}`}
                      </span>
                      <span>{computed.weekdayDisplay}</span>
                      {computed.lunarDisplay && <span>{computed.lunarDisplay}</span>}
                    </div>

                    {item.note && (
                      <p className="max-w-xl text-xs leading-relaxed text-white/85 sm:text-sm">
                        {item.note}
                      </p>
                    )}

                    {/* 多日持续事件进行中进度条 */}
                    {isOngoing && computed.durationDays > 1 && (
                      <div className="max-w-md space-y-1.5 pt-1">
                        <div className="flex justify-between text-xs font-medium text-white/90">
                          <span>
                            当前进度：第 {computed.currentDayIndex} 天 / 共 {computed.durationDays} 天
                          </span>
                          <span>
                            {computed.remainingSpanDays > 0
                              ? `距结束还剩 ${computed.remainingSpanDays} 天`
                              : '最后一天 · 今日收官'}
                          </span>
                        </div>
                        <div className="h-2.5 overflow-hidden rounded-full bg-black/25">
                          <div
                            className="h-full rounded-full bg-white transition-all"
                            style={{ width: `${computed.spanProgress}%` }}
                          />
                        </div>
                      </div>
                    )}

                    {/* 纪念日里程碑胶囊 */}
                    {isAnniv && computed.nextMilestone && (
                      <div className="inline-flex items-center gap-1.5 rounded-xl bg-black/20 px-3 py-1.5 text-xs backdrop-blur-sm">
                        <Trophy className="size-3.5 text-amber-300" />
                        <span>
                          距离满 <strong>{computed.nextMilestone.targetDays} 天</strong> 还有{' '}
                          <strong>{computed.nextMilestone.daysLeft}</strong> 天（{computed.nextMilestone.dateYmd}）
                        </span>
                      </div>
                    )}
                  </div>

                  {/* 右侧超大数字 + 实时秒表 */}
                  <div className="flex flex-col items-start gap-3 lg:items-end">
                    <div className="text-left lg:text-right">
                      <div className="text-xs font-medium tracking-wider uppercase text-white/80">
                        {isAnniv
                          ? '已累计陪伴'
                          : isOngoing
                            ? computed.durationDays > 1
                              ? `进行中 · 第 ${computed.currentDayIndex} 天`
                              : '目标日已到来'
                            : computed.phase === 'upcoming'
                              ? '距离开始还有'
                              : '已经过去'}
                      </div>
                      <div className="mt-1 flex items-baseline gap-2 lg:justify-end">
                        <span className="font-mono text-5xl font-black tracking-tight tabular-nums sm:text-6xl">
                          {isAnniv
                            ? computed.elapsedDays
                            : isOngoing
                              ? computed.durationDays > 1
                                ? `${computed.currentDayIndex}/${computed.durationDays}`
                                : 'TODAY'
                              : computed.phase === 'upcoming'
                                ? computed.daysUntilStart
                                : Math.abs(computed.daysUntilEnd)}
                        </span>
                        {!(isOngoing && computed.durationDays === 1) && (
                          <span className="text-lg font-semibold text-white/90">天</span>
                        )}
                      </div>

                      {isAnniv && computed.nextAnniversaryNumber && (
                        <div className="mt-1 text-xs text-white/85">
                          距离第 {computed.nextAnniversaryNumber} 周年还有{' '}
                          <strong className="font-mono">{computed.daysUntilStart}</strong> 天
                        </div>
                      )}
                    </div>

                    {/* 实时跳动的时分秒小块 */}
                    {(computed.phase === 'upcoming' || isOngoing) && (
                      <div className="flex items-center gap-1.5 font-mono text-xs">
                        {[
                          { v: computed.hms.days, u: '天' },
                          { v: pad2(computed.hms.hours), u: '时' },
                          { v: pad2(computed.hms.minutes), u: '分' },
                          { v: pad2(computed.hms.seconds), u: '秒' },
                        ].map((b) => (
                          <span
                            key={b.u}
                            className="flex min-w-[48px] flex-col items-center rounded-xl bg-black/20 px-2 py-1.5 backdrop-blur-sm"
                          >
                            <strong className="text-base font-bold tabular-nums">{b.v}</strong>
                            <span className="text-[10px] text-white/75">{b.u}</span>
                          </span>
                        ))}
                      </div>
                    )}

                    {/* 导出操作条（导出海报时通过 data-poster-ignore 隐藏） */}
                    <div data-poster-ignore="true" className="flex flex-wrap items-center gap-2 pt-1">
                      <button
                        type="button"
                        disabled={exportingPoster}
                        onClick={() => void handleExportPoster()}
                        className="inline-flex h-8 items-center gap-1.5 rounded-xl bg-white/20 px-3 text-xs font-medium text-white backdrop-blur-sm transition-colors hover:bg-white/30"
                      >
                        {exportingPoster ? <Loader2 className="size-3.5 animate-spin" /> : <ImageDown className="size-3.5" />}
                        保存分享海报
                      </button>
                      <button
                        type="button"
                        onClick={() => handleExportIcs([item], `${item.title}.ics`)}
                        className="inline-flex h-8 items-center gap-1.5 rounded-xl bg-white/20 px-3 text-xs font-medium text-white backdrop-blur-sm transition-colors hover:bg-white/30"
                      >
                        <CalendarPlus className="size-3.5" />
                        导入系统日历
                      </button>
                    </div>
                  </div>
                </div>
              </section>
            )
          })()}

          {/* ==================== 筛选与搜索控制条 ==================== */}
          <section className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <Segmented
                size="sm"
                value={statusFilter}
                onChange={(v) => setStatusFilter(v as StatusFilter)}
                options={[
                  { value: 'all', label: `全部 (${counts.all})` },
                  { value: 'ongoing', label: `进行中 (${counts.ongoing})` },
                  { value: 'upcoming', label: `即将到来 (${counts.upcoming})` },
                  { value: 'anniversary', label: `纪念日 (${counts.anniversary})` },
                  { value: 'past', label: `已结束 (${counts.past})` },
                ]}
              />

              <select
                value={catFilter}
                onChange={(e) => setCatFilter(e.target.value as CountdownCategory | 'all')}
                className="border-border bg-card-solid/80 h-9 rounded-xl border px-3 text-xs outline-none"
              >
                <option value="all">全部分类</option>
                {COUNTDOWN_CATEGORIES.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.emoji} {c.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="relative min-w-[200px] sm:w-64">
              <Search className="text-muted-foreground pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="搜索倒数日标题、日期或备注…"
                className="border-border bg-card-solid/80 focus:border-primary/60 h-9 w-full rounded-xl border pr-3 pl-8 text-xs outline-none"
              />
            </div>
          </section>

          {/* ==================== 倒数日卡片列表网格 ==================== */}
          {filtered.length === 0 ? (
            <div className="glass rounded-2xl border py-14 text-center text-sm text-muted-foreground">
              当前筛选条件下没有匹配的倒数日
            </div>
          ) : (
            <section className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
              {filtered.map(({ item, computed }) => {
                const catMeta = CATEGORY_META_MAP[item.category] || CATEGORY_META_MAP.life
                const isHero = heroEntry?.item.id === item.id
                const isOngoing = computed.phase === 'ongoing'
                const isAnniv = item.mode === 'anniversary'

                return (
                  <article
                    key={item.id}
                    onClick={() => setFocusedId(item.id)}
                    className={cn(
                      'glass group relative flex cursor-pointer flex-col justify-between overflow-hidden rounded-2xl border p-4 transition-all hover:-translate-y-0.5 hover:shadow-md',
                      isHero && 'ring-primary/50 ring-2',
                    )}
                  >
                    {/* 顶部色条 */}
                    <div
                      className="absolute inset-x-0 top-0 h-1"
                      style={{ background: `linear-gradient(90deg, ${item.color}, ${catMeta.gradient[1]})` }}
                    />

                    <div className="space-y-3 pt-1">
                      {/* 标题行 + 核心天数 */}
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex min-w-0 items-start gap-2.5">
                          <span
                            className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-xl text-lg text-white shadow-sm"
                            style={{ background: item.color }}
                          >
                            {item.icon}
                          </span>
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <h3 className="truncate text-sm font-bold">{item.title}</h3>
                              {item.pinned && <Pin className="text-primary size-3 shrink-0 fill-current" />}
                            </div>
                            <div className="text-muted-foreground mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px]">
                              <span>{catMeta.label}</span>
                              {computed.durationDays > 1 && (
                                <span className="bg-primary/12 text-primary rounded px-1.5 py-0.5 font-semibold">
                                  持续 {computed.durationDays} 天
                                </span>
                              )}
                              {item.repeatRule !== 'none' && (
                                <span>· {item.calendar === 'lunar' ? '农历每年' : REPEAT_RULE_LABELS[item.repeatRule]}</span>
                              )}
                            </div>
                          </div>
                        </div>

                        {/* 右上大数字 */}
                        <div className="shrink-0 text-right">
                          {isOngoing ? (
                            <div className="flex flex-col items-end">
                              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-bold text-emerald-600 dark:text-emerald-400">
                                <span className="size-1.5 animate-pulse rounded-full bg-emerald-500" />
                                进行中
                              </span>
                              <span className="mt-0.5 font-mono text-lg font-black tabular-nums" style={{ color: item.color }}>
                                {computed.durationDays > 1
                                  ? `${computed.currentDayIndex}/${computed.durationDays}天`
                                  : '今天'}
                              </span>
                            </div>
                          ) : isAnniv ? (
                            <div>
                              <div className="text-muted-foreground text-[10px]">已累计</div>
                              <div className="font-mono text-2xl font-black leading-none tabular-nums" style={{ color: item.color }}>
                                {computed.elapsedDays}
                                <span className="text-muted-foreground ml-0.5 text-xs font-medium">天</span>
                              </div>
                            </div>
                          ) : computed.phase === 'upcoming' ? (
                            <div>
                              <div className="text-muted-foreground text-[10px]">还有</div>
                              <div className="font-mono text-2xl font-black leading-none tabular-nums" style={{ color: item.color }}>
                                {computed.daysUntilStart}
                                <span className="text-muted-foreground ml-0.5 text-xs font-medium">天</span>
                              </div>
                            </div>
                          ) : (
                            <div>
                              <div className="text-muted-foreground text-[10px]">已过去</div>
                              <div className="text-muted-foreground font-mono text-2xl font-black leading-none tabular-nums">
                                {Math.abs(computed.daysUntilEnd)}
                                <span className="ml-0.5 text-xs font-medium">天</span>
                              </div>
                            </div>
                          )}
                        </div>
                      </div>

                      {/* 多日进行中卡片进度条 */}
                      {isOngoing && computed.durationDays > 1 && (
                        <div className="space-y-1">
                          <div className="text-muted-foreground flex justify-between text-[11px]">
                            <span>第 {computed.currentDayIndex} / {computed.durationDays} 天</span>
                            <span>
                              {computed.remainingSpanDays > 0
                                ? `还剩 ${computed.remainingSpanDays} 天结束`
                                : '今日结束'}
                            </span>
                          </div>
                          <div className="bg-foreground/[0.08] h-1.5 overflow-hidden rounded-full">
                            <div
                              className="h-full rounded-full transition-all"
                              style={{ width: `${computed.spanProgress}%`, background: item.color }}
                            />
                          </div>
                        </div>
                      )}

                      {/* 日期区间与农历/备注 */}
                      <div className="text-muted-foreground space-y-1 text-xs">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[11px]">
                          <span className="text-foreground/85">
                            {computed.durationDays > 1
                              ? `${computed.startYmd} ~ ${computed.endYmd}`
                              : computed.startYmd}
                            {item.showTime && ` ${item.startTime}`}
                          </span>
                          <span>{computed.weekdayDisplay}</span>
                          {computed.lunarDisplay && <span>· {computed.lunarDisplay}</span>}
                        </div>
                        {isAnniv && computed.nextAnniversaryNumber && (
                          <div className="text-[11px] text-indigo-600 dark:text-indigo-400">
                            距第 {computed.nextAnniversaryNumber} 周年还有 {computed.daysUntilStart} 天
                            {computed.nextMilestone && ` · 距 ${computed.nextMilestone.targetDays} 天还差 ${computed.nextMilestone.daysLeft} 天`}
                          </div>
                        )}
                        {item.note && <p className="line-clamp-2 text-[11px] leading-relaxed">{item.note}</p>}
                      </div>
                    </div>

                    {/* 底部：邮件提醒状态 + 快捷操作按钮 */}
                    <div
                      className="mt-4 flex items-center justify-between gap-2 border-t pt-2.5"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <button
                        type="button"
                        onClick={() => void handleToggleRemind(item)}
                        className={cn(
                          'inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium transition-colors',
                          item.remindEnabled && isCloudMode
                            ? 'bg-emerald-500/12 text-emerald-700 hover:bg-emerald-500/20 dark:text-emerald-400'
                            : 'bg-foreground/[0.05] text-muted-foreground hover:text-foreground',
                        )}
                        title={
                          item.remindEnabled && isCloudMode
                            ? `提前 ${item.remindOffsets.join('/')} 天 · ${item.remindTime} 发邮件`
                            : '点击开启邮件定时提醒'
                        }
                      >
                        {item.remindEnabled && isCloudMode ? (
                          <>
                            <Bell className="size-3" />
                            <span>
                              {item.remindTime} 提醒
                              {item.remindOffsets.length > 0 && ` (${item.remindOffsets.length}节点)`}
                            </span>
                          </>
                        ) : (
                          <>
                            <BellOff className="size-3" />
                            <span>未开提醒</span>
                          </>
                        )}
                      </button>

                      <div className="flex items-center gap-1">
                        {isCloudMode && (
                          <button
                            type="button"
                            disabled={testingId === item.id}
                            onClick={() => void handleTestRemindMail(item)}
                            title="立即发送一封测试提醒邮件"
                            className="text-muted-foreground hover:text-primary hover:bg-foreground/[0.06] flex size-7 items-center justify-center rounded-lg transition-colors"
                          >
                            {testingId === item.id ? (
                              <Loader2 className="size-3.5 animate-spin" />
                            ) : (
                              <Send className="size-3.5" />
                            )}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => void handleTogglePin(item)}
                          title={item.pinned ? '取消置顶' : '置顶到大屏'}
                          className={cn(
                            'hover:bg-foreground/[0.06] flex size-7 items-center justify-center rounded-lg transition-colors',
                            item.pinned ? 'text-primary' : 'text-muted-foreground hover:text-foreground',
                          )}
                        >
                          <Pin className="size-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingItem(item)
                            setModalOpen(true)
                          }}
                          title="编辑"
                          className="text-muted-foreground hover:text-foreground hover:bg-foreground/[0.06] flex size-7 items-center justify-center rounded-lg transition-colors"
                        >
                          <Edit3 className="size-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDelete(item)}
                          title="删除"
                          className="text-muted-foreground hover:text-rose-500 hover:bg-rose-500/10 flex size-7 items-center justify-center rounded-lg transition-colors"
                        >
                          <Trash2 className="size-3.5" />
                        </button>
                      </div>
                    </div>
                  </article>
                )
              })}
            </section>
          )}
        </>
      )}

      {/* 新建 / 编辑弹窗 */}
      <CountdownEditorModal
        open={modalOpen}
        editingItem={editingItem}
        isLoggedIn={isCloudMode}
        userEmail={authUser?.email}
        saving={saving}
        onClose={() => {
          setModalOpen(false)
          setEditingItem(null)
        }}
        onRequestLogin={() => {
          setModalOpen(false)
          openAuthModal('login')
        }}
        onSubmit={handleSaveItem}
      />
    </div>
  )
}
