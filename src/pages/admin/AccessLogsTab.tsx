import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react'
import {
  Calendar,
  ChevronLeft,
  ChevronRight,
  Clock3,
  Flame,
  Globe,
  Loader2,
  RefreshCw,
  Search,
  Shield,
  Terminal,
  User,
  Users,
} from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Segmented } from '@/components/ui/segmented'
import { cn } from '@/lib/utils'

interface LogEntry {
  time: string
  ip: string
  method: string
  path: string
  feature: string
  status: number
  durationMs: number
  bytes: number
  ua: string
  userId?: number | null
  userEmail?: string
  userNickname?: string
  userRole?: string
}

interface UserStatItem {
  userId: number | null
  email: string
  nickname: string
  role: string
  totalCount: number
  errorCount: number
  authFailCount: number
  firstSeen: string
  lastSeen: string
  lastIp: string
  ips: string[]
  features: Record<string, { count: number; lastAt: string }>
}

interface IpStatItem {
  totalCount: number
  errorCount: number
  authFailCount: number
  firstSeen: string
  lastSeen: string
  lastUa: string
  users?: string[]
  features: Record<string, { count: number; lastAt: string }>
}

interface FeatureStatItem {
  count: number
  ips: string[]
  users?: string[]
  lastAt: string
}

interface DayStats {
  date: string
  updatedAt: string
  totalRequests: number
  uniqueIps: number
  uniqueUsers: number
  byFeature: Record<string, FeatureStatItem>
  byIp: Record<string, IpStatItem>
  byUser: Record<string, UserStatItem>
}

interface SummaryResponse {
  enabled: boolean
  retentionDays: number
  date: string
  availableDates: string[]
  stats: DayStats | null
}

interface EntriesResponse {
  ok: boolean
  date: string
  total: number
  page: number
  pageSize: number
  entries: LogEntry[]
}

type LogView = 'entries' | 'byUser' | 'byFeature' | 'byIp'

async function fetchLogApi<T>(url: string): Promise<T> {
  const res = await fetch(url, { credentials: 'include' })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data?.message || `请求失败（HTTP ${res.status}）`)
  return data as T
}

function statusBadgeCls(status: number): string {
  if (status >= 500) return 'bg-rose-500/15 text-rose-600 dark:text-rose-400'
  if (status === 401 || status === 403 || status === 429) {
    return 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
  }
  if (status >= 400) return 'bg-orange-500/15 text-orange-600 dark:text-orange-400'
  return 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-400'
}

/** 管理后台 · 访问日志与用户行为查看面板 */
export function AccessLogsTab() {
  const [view, setView] = useState<LogView>('entries')
  const [selectedDate, setSelectedDate] = useState('')
  const [availableDates, setAvailableDates] = useState<string[]>([])
  const [logEnabled, setLogEnabled] = useState(true)
  const [retentionDays, setRetentionDays] = useState(14)
  const [stats, setStats] = useState<DayStats | null>(null)

  // 明细筛选与分页
  const [userFilter, setUserFilter] = useState('all')
  const [statusFilter, setStatusFilter] = useState('all')
  const [keyword, setKeyword] = useState('')
  const [appliedKeyword, setAppliedKeyword] = useState('')
  const [page, setPage] = useState(1)
  const pageSize = 40

  const [entries, setEntries] = useState<LogEntry[]>([])
  const [totalEntries, setTotalEntries] = useState(0)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)

  const loadData = useCallback(
    async (silent = false) => {
      if (silent) setRefreshing(true)
      else setLoading(true)

      try {
        const dateParam = selectedDate ? `&date=${encodeURIComponent(selectedDate)}` : ''
        const sumUrl = `/api/admin/logs/summary?recent=0${dateParam}`
        const entParams = new URLSearchParams({
          user: userFilter,
          status: statusFilter,
          page: String(page),
          pageSize: String(pageSize),
        })
        if (selectedDate) entParams.set('date', selectedDate)
        if (appliedKeyword.trim()) entParams.set('q', appliedKeyword.trim())

        const [sumRes, entRes] = await Promise.all([
          fetchLogApi<SummaryResponse>(sumUrl),
          fetchLogApi<EntriesResponse>(`/api/admin/logs/entries?${entParams.toString()}`),
        ])

        setLogEnabled(sumRes.enabled)
        setRetentionDays(sumRes.retentionDays)
        setAvailableDates(sumRes.availableDates || [])
        if (!selectedDate && sumRes.date) setSelectedDate(sumRes.date)
        setStats(sumRes.stats)
        setEntries(entRes.entries || [])
        setTotalEntries(entRes.total || 0)
      } catch (err) {
        toast.error(err instanceof Error ? err.message : '加载访问日志失败')
      } finally {
        setLoading(false)
        setRefreshing(false)
      }
    },
    [selectedDate, userFilter, statusFilter, appliedKeyword, page],
  )

  useEffect(() => {
    void loadData()
  }, [loadData])

  // 当日聚合排序数据
  const userRows = useMemo(() => {
    if (!stats?.byUser) return []
    return Object.entries(stats.byUser)
      .map(([key, item]) => ({ key, ...item }))
      .sort((a, b) => b.totalCount - a.totalCount)
  }, [stats])

  const featureRows = useMemo(() => {
    if (!stats?.byFeature) return []
    return Object.entries(stats.byFeature)
      .map(([name, item]) => ({ name, ...item }))
      .sort((a, b) => b.count - a.count)
  }, [stats])

  const ipRows = useMemo(() => {
    if (!stats?.byIp) return []
    return Object.entries(stats.byIp)
      .map(([ip, item]) => ({ ip, ...item }))
      .sort((a, b) => b.totalCount - a.totalCount)
  }, [stats])

  const totalErrorCount = useMemo(() => {
    if (!stats?.byIp) return 0
    return Object.values(stats.byIp).reduce(
      (sum, ip) => sum + Number(ip.errorCount || 0) + Number(ip.authFailCount || 0),
      0,
    )
  }, [stats])

  const knownEmails = useMemo(
    () => userRows.filter((u) => u.email).map((u) => ({ email: u.email, nickname: u.nickname })),
    [userRows],
  )

  const maxFeatureCount = featureRows[0]?.count || 1
  const totalPages = Math.max(1, Math.ceil(totalEntries / pageSize))

  const handleSearch = (e: FormEvent) => {
    e.preventDefault()
    setPage(1)
    setAppliedKeyword(keyword.trim())
  }

  const jumpToUserEntries = (email: string) => {
    setUserFilter(email || 'guest')
    setStatusFilter('all')
    setKeyword('')
    setAppliedKeyword('')
    setPage(1)
    setView('entries')
  }

  const jumpToIpEntries = (ip: string) => {
    setUserFilter('all')
    setStatusFilter('all')
    setKeyword(ip)
    setAppliedKeyword(ip)
    setPage(1)
    setView('entries')
  }

  if (!logEnabled && !loading) {
    return (
      <section className="glass rounded-2xl border p-8 text-center">
        <Terminal className="text-muted-foreground mx-auto size-8" />
        <p className="mt-3 text-sm font-medium">服务端访问日志已关闭</p>
        <p className="text-muted-foreground mt-1 text-xs">
          请在 <code>server/config.json</code> 中将 <code>logging.enabled</code> 设为 <code>true</code> 后重启服务。
        </p>
      </section>
    )
  }

  return (
    <div className="space-y-4">
      {/* 顶部日期选择 + 当日指标汇总 */}
      <section className="glass flex flex-wrap items-center justify-between gap-3 rounded-2xl border p-4">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2">
            <Calendar className="text-primary size-4" />
            <select
              value={selectedDate}
              onChange={(e) => {
                setSelectedDate(e.target.value)
                setPage(1)
              }}
              className="border-border bg-card-solid/80 focus:border-primary/60 h-9 rounded-xl border px-3 font-mono text-xs outline-none"
            >
              {availableDates.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
          </div>
          <div className="text-muted-foreground flex flex-wrap items-center gap-3 text-xs">
            <span>
              总请求 <strong className="text-foreground font-mono">{stats?.totalRequests ?? 0}</strong>
            </span>
            <span>
              登录用户 <strong className="text-primary font-mono">{stats?.uniqueUsers ?? 0}</strong>
            </span>
            <span>
              独立 IP <strong className="text-foreground font-mono">{stats?.uniqueIps ?? 0}</strong>
            </span>
            <span>
              异常/拦截{' '}
              <strong
                className={cn(
                  'font-mono',
                  totalErrorCount > 0 ? 'text-amber-600 dark:text-amber-400' : 'text-foreground',
                )}
              >
                {totalErrorCount}
              </strong>
            </span>
            <span className="hidden sm:inline">（自动保留 {retentionDays} 天）</span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Segmented
            size="sm"
            value={view}
            onChange={(v) => setView(v as LogView)}
            options={[
              { value: 'entries', label: '请求明细' },
              { value: 'byUser', label: `按用户 (${userRows.length})` },
              { value: 'byFeature', label: '功能热度' },
              { value: 'byIp', label: `来源 IP (${ipRows.length})` },
            ]}
          />
          <Button variant="outline" size="sm" disabled={refreshing} onClick={() => void loadData(true)}>
            <RefreshCw className={cn('size-3.5', refreshing && 'animate-spin')} />
            刷新
          </Button>
        </div>
      </section>

      {loading ? (
        <div className="glass flex items-center justify-center gap-2 rounded-2xl border py-16 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" />
          正在读取访问日志…
        </div>
      ) : view === 'entries' ? (
        /* ==================== 视图 1：请求明细流 ==================== */
        <section className="glass space-y-4 rounded-2xl border p-4 sm:p-5">
          {/* 多维筛选条 */}
          <form onSubmit={handleSearch} className="flex flex-wrap items-center gap-2.5">
            <select
              value={userFilter}
              onChange={(e) => {
                setUserFilter(e.target.value)
                setPage(1)
              }}
              className="border-border bg-card-solid/80 h-9 rounded-xl border px-3 text-xs outline-none"
            >
              <option value="all">全部访问者</option>
              <option value="logged_in">仅已登录用户</option>
              <option value="guest">仅未登录游客</option>
              {knownEmails.map((u) => (
                <option key={u.email} value={u.email}>
                  {u.nickname} ({u.email})
                </option>
              ))}
            </select>

            <select
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value)
                setPage(1)
              }}
              className="border-border bg-card-solid/80 h-9 rounded-xl border px-3 text-xs outline-none"
            >
              <option value="all">全部状态码</option>
              <option value="2xx">正常（2xx / 3xx）</option>
              <option value="error">全部异常（≥ 400）</option>
              <option value="auth">鉴权/限流（401 / 403 / 429）</option>
              <option value="5xx">服务端报错（5xx）</option>
            </select>

            <div className="relative min-w-[200px] flex-1">
              <Search className="text-muted-foreground pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2" />
              <input
                type="text"
                value={keyword}
                onChange={(e) => setKeyword(e.target.value)}
                placeholder="筛选 IP、路径、功能名、邮箱或终端…"
                className="border-border bg-card-solid/80 focus:border-primary/60 h-9 w-full rounded-xl border pr-3 pl-8 text-xs outline-none"
              />
            </div>

            <Button type="submit" variant="secondary" size="sm" className="h-9">
              筛选
            </Button>
            {(userFilter !== 'all' || statusFilter !== 'all' || appliedKeyword) && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-9 text-xs"
                onClick={() => {
                  setUserFilter('all')
                  setStatusFilter('all')
                  setKeyword('')
                  setAppliedKeyword('')
                  setPage(1)
                }}
              >
                重置
              </Button>
            )}
          </form>

          {entries.length === 0 ? (
            <div className="text-muted-foreground py-12 text-center text-sm">
              当前筛选条件下暂无访问明细记录
            </div>
          ) : (
            <>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[860px] text-left text-xs">
                  <thead>
                    <tr className="text-muted-foreground border-b">
                      <th className="pb-2.5 font-medium">时间</th>
                      <th className="pb-2.5 font-medium">访问用户</th>
                      <th className="pb-2.5 font-medium">来源 IP / 终端</th>
                      <th className="pb-2.5 font-medium">功能归类</th>
                      <th className="pb-2.5 font-medium">请求路径</th>
                      <th className="pb-2.5 text-right font-medium">状态 / 耗时</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {entries.map((e, idx) => (
                      <tr key={`${e.time}-${e.ip}-${idx}`} className="hover:bg-foreground/[0.02]">
                        <td className="py-2.5 pr-3 font-mono whitespace-nowrap text-muted-foreground tabular-nums">
                          <span className="inline-flex items-center gap-1">
                            <Clock3 className="size-3" />
                            {e.time.slice(11)}
                          </span>
                        </td>
                        <td className="py-2.5 pr-3 whitespace-nowrap">
                          {e.userEmail ? (
                            <button
                              type="button"
                              onClick={() => jumpToUserEntries(e.userEmail || '')}
                              className="hover:underline inline-flex items-center gap-1.5 text-left"
                              title={`点击仅看 ${e.userEmail} 的日志`}
                            >
                              <span className="font-medium text-foreground">
                                {e.userNickname || e.userEmail.split('@')[0]}
                              </span>
                              {e.userRole === 'admin' && (
                                <span className="bg-primary/15 text-primary inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[10px] font-medium">
                                  <Shield className="size-2.5" />
                                  管
                                </span>
                              )}
                            </button>
                          ) : (
                            <span className="text-muted-foreground">游客</span>
                          )}
                        </td>
                        <td className="py-2.5 pr-3 whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => jumpToIpEntries(e.ip)}
                            className="font-mono hover:text-primary hover:underline"
                          >
                            {e.ip}
                          </button>
                          <span className="text-muted-foreground ml-1.5 text-[11px]">{e.ua}</span>
                        </td>
                        <td className="py-2.5 pr-3 whitespace-nowrap font-medium">{e.feature}</td>
                        <td className="max-w-[260px] truncate py-2.5 pr-3 font-mono text-muted-foreground" title={`${e.method} ${e.path}`}>
                          <span className="text-foreground/80 mr-1.5 font-semibold">{e.method}</span>
                          {e.path}
                        </td>
                        <td className="py-2.5 text-right whitespace-nowrap">
                          <span className={cn('rounded-md px-1.5 py-0.5 font-mono font-semibold', statusBadgeCls(e.status))}>
                            {e.status}
                          </span>
                          <span className="text-muted-foreground ml-2 font-mono tabular-nums">
                            {e.durationMs}ms
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* 分页栏 */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3 text-xs text-muted-foreground">
                <span>
                  共 <strong className="text-foreground">{totalEntries}</strong> 条匹配明细 · 第 {page} / {totalPages} 页
                </span>
                <div className="flex items-center gap-1.5">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={page <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    className="h-8 px-2.5"
                  >
                    <ChevronLeft className="size-3.5" />
                    上一页
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={page >= totalPages}
                    onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                    className="h-8 px-2.5"
                  >
                    下一页
                    <ChevronRight className="size-3.5" />
                  </Button>
                </div>
              </div>
            </>
          )}
        </section>
      ) : view === 'byUser' ? (
        /* ==================== 视图 2：按登录用户维度聚合 ==================== */
        <section className="glass space-y-3 rounded-2xl border p-4 sm:p-5">
          <div>
            <h2 className="flex items-center gap-2 text-base font-semibold">
              <Users className="text-primary size-4" />
              按用户维度使用统计（{selectedDate}）
            </h2>
            <p className="text-muted-foreground text-xs">
              自动关联已登录账号与未登录游客，点击任意用户可直接下钻查看其全部操作明细。
            </p>
          </div>

          {userRows.length === 0 ? (
            <div className="text-muted-foreground py-12 text-center text-sm">当日暂无用户访问记录</div>
          ) : (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {userRows.map((u) => {
                const topFeatures = Object.entries(u.features || {})
                  .sort((a, b) => b[1].count - a[1].count)
                  .slice(0, 4)
                const isGuest = !u.email
                return (
                  <div
                    key={u.key}
                    className="bg-foreground/[0.02] flex flex-col justify-between gap-3 rounded-xl border p-4"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-center gap-2.5">
                        <span
                          className={cn(
                            'flex size-9 shrink-0 items-center justify-center rounded-xl text-sm font-bold',
                            u.role === 'admin'
                              ? 'from-primary bg-gradient-to-br to-cyan-500 text-white'
                              : isGuest
                                ? 'bg-foreground/10 text-muted-foreground'
                                : 'bg-primary/15 text-primary',
                          )}
                        >
                          {isGuest ? <User className="size-4" /> : u.nickname.slice(0, 1).toUpperCase()}
                        </span>
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 text-sm font-semibold">
                            <span className="truncate">{u.nickname}</span>
                            {u.role === 'admin' && (
                              <span className="bg-primary/15 text-primary inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[10px]">
                                <Shield className="size-2.5" />
                                管理员
                              </span>
                            )}
                          </div>
                          <div className="text-muted-foreground truncate text-xs">
                            {u.email || '未登录访客汇总'}
                          </div>
                        </div>
                      </div>
                      <div className="text-right">
                        <div className="font-mono text-lg font-bold tabular-nums">{u.totalCount}</div>
                        <div className="text-muted-foreground text-[11px]">次请求</div>
                      </div>
                    </div>

                    {topFeatures.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {topFeatures.map(([feat, f]) => (
                          <span
                            key={feat}
                            className="bg-foreground/[0.05] rounded-lg px-2 py-0.5 text-[11px] text-foreground/85"
                          >
                            {feat} ×{f.count}
                          </span>
                        ))}
                      </div>
                    )}

                    <div className="text-muted-foreground flex flex-wrap items-center justify-between gap-2 border-t pt-2.5 text-[11px]">
                      <span>
                        最近 IP <code className="text-foreground">{u.lastIp}</code> · 活跃于 {u.lastSeen.slice(11)}
                      </span>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-7 px-2 text-xs text-primary"
                        onClick={() => jumpToUserEntries(u.email)}
                      >
                        查看明细 →
                      </Button>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </section>
      ) : view === 'byFeature' ? (
        /* ==================== 视图 3：功能热度排行 ==================== */
        <section className="glass space-y-4 rounded-2xl border p-4 sm:p-5">
          <div>
            <h2 className="flex items-center gap-2 text-base font-semibold">
              <Flame className="size-4 text-amber-500" />
              当日功能与接口热度排行（{selectedDate}）
            </h2>
          </div>

          {featureRows.length === 0 ? (
            <div className="text-muted-foreground py-12 text-center text-sm">当日暂无功能统计</div>
          ) : (
            <div className="space-y-2.5">
              {featureRows.map((f) => {
                const pct = Math.max(4, Math.round((f.count / maxFeatureCount) * 100))
                return (
                  <div key={f.name} className="space-y-1">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="font-medium">{f.name}</span>
                      <span className="text-muted-foreground font-mono tabular-nums">
                        <strong className="text-foreground">{f.count}</strong> 次 · {f.ips.length} IP
                        {f.users && f.users.length > 0 ? ` · ${f.users.length} 登录用户` : ''} · 最近{' '}
                        {f.lastAt.slice(11)}
                      </span>
                    </div>
                    <div className="bg-foreground/[0.06] h-2 overflow-hidden rounded-full">
                      <div
                        className="from-primary h-full rounded-full bg-gradient-to-r to-cyan-500 transition-all"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </section>
      ) : (
        /* ==================== 视图 4：来源 IP 与关联账号 ==================== */
        <section className="glass space-y-4 rounded-2xl border p-4 sm:p-5">
          <div>
            <h2 className="flex items-center gap-2 text-base font-semibold">
              <Globe className="size-4 text-sky-500" />
              来源 IP 活跃与安全排查（{selectedDate}）
            </h2>
            <p className="text-muted-foreground text-xs">
              快速识别异常高频或多次触发鉴权失败的 IP，并查看每个 IP 关联过的登录账号。
            </p>
          </div>

          {ipRows.length === 0 ? (
            <div className="text-muted-foreground py-12 text-center text-sm">当日暂无来源 IP 记录</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[740px] text-left text-xs">
                <thead>
                  <tr className="text-muted-foreground border-b">
                    <th className="pb-2.5 font-medium">IP 地址</th>
                    <th className="pb-2.5 font-medium">关联登录账号</th>
                    <th className="pb-2.5 font-medium">请求总数</th>
                    <th className="pb-2.5 font-medium">鉴权失败 / 异常</th>
                    <th className="pb-2.5 font-medium">最近终端与活跃时间</th>
                    <th className="pb-2.5 text-right font-medium">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {ipRows.map((row) => (
                    <tr key={row.ip} className="hover:bg-foreground/[0.02]">
                      <td className="py-3 pr-3 font-mono font-semibold">{row.ip}</td>
                      <td className="py-3 pr-3">
                        {row.users && row.users.length > 0 ? (
                          <div className="flex flex-wrap gap-1">
                            {row.users.map((em) => (
                              <span
                                key={em}
                                className="bg-primary/10 text-primary rounded-md px-1.5 py-0.5 font-mono text-[11px]"
                              >
                                {em}
                              </span>
                            ))}
                          </div>
                        ) : (
                          <span className="text-muted-foreground">仅游客访问</span>
                        )}
                      </td>
                      <td className="py-3 pr-3 font-mono font-semibold tabular-nums">{row.totalCount}</td>
                      <td className="py-3 pr-3 font-mono tabular-nums">
                        <span className={row.authFailCount > 0 ? 'font-semibold text-amber-600 dark:text-amber-400' : 'text-muted-foreground'}>
                          401/403: {row.authFailCount}
                        </span>
                        <span className="text-muted-foreground mx-1.5">·</span>
                        <span className={row.errorCount > 0 ? 'font-semibold text-rose-500' : 'text-muted-foreground'}>
                          其他异常: {row.errorCount}
                        </span>
                      </td>
                      <td className="py-3 pr-3 text-muted-foreground">
                        {row.lastUa} · {row.lastSeen.slice(11)}
                      </td>
                      <td className="py-3 text-right">
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-7 px-2 text-xs text-primary"
                          onClick={() => jumpToIpEntries(row.ip)}
                        >
                          看明细 →
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </div>
  )
}
