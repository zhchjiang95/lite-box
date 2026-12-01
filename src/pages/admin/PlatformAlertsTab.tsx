import { useCallback, useEffect, useState } from 'react'
import {
  Activity,
  AlertOctagon,
  AlertTriangle,
  BellOff,
  Check,
  CheckCheck,
  Cpu,
  HardDrive,
  Info,
  Loader2,
  Mail,
  Power,
  RefreshCw,
  Save,
  ShieldAlert,
  Sparkles,
  Trash2,
  Zap,
} from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/field'
import { cn } from '@/lib/utils'

interface AlertConfig {
  enabled: boolean
  cooldownMinutes: number
  error5xxEnabled: boolean
  error5xxWindowMinutes: number
  error5xxThreshold: number
  authBruteforceEnabled: boolean
  authBruteforceWindowMinutes: number
  authBruteforceThreshold: number
  ipSpikeEnabled: boolean
  ipSpikeWindowMinutes: number
  ipSpikeThreshold: number
  highMemoryEnabled: boolean
  highMemoryPercent: number
  lowDiskEnabled: boolean
  lowDiskFreeMb: number
  serverStartupEnabled: boolean
}

interface SystemHealth {
  hostname: string
  platform: string
  nodeVersion: string
  cpuCores: number
  uptimeSec: number
  memory: {
    totalBytes: number
    usedBytes: number
    freeBytes: number
    usedPercent: number
    processRssBytes: number
  }
  disk: {
    path: string
    totalBytes: number
    freeBytes: number
    usedBytes: number
    freeMb: number
    usedPercent: number
  } | null
  sampledAt: number
}

interface AlertEventItem {
  id: number
  ruleKey: string
  severity: 'critical' | 'warning' | 'info' | string
  title: string
  summary: string
  sourceIp: string
  userEmail: string
  notified: boolean
  acknowledged: boolean
  acknowledgedAt: number | null
  createdAt: number
}

interface AlertOverviewResp {
  config: AlertConfig
  notifyPrefs: { onPlatformAlert: boolean }
  health: SystemHealth
  unacknowledgedCount: number
  stats24h: { total: number; critical: number; warning: number; info: number }
  events: AlertEventItem[]
}

async function alertApi<T>(url: string, init: RequestInit = {}): Promise<T> {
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

function formatGb(bytes: number): string {
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`
}

function formatUptime(sec: number): string {
  const d = Math.floor(sec / 86400)
  const h = Math.floor((sec % 86400) / 3600)
  const m = Math.floor((sec % 3600) / 60)
  if (d > 0) return `${d} 天 ${h} 小时`
  if (h > 0) return `${h} 小时 ${m} 分钟`
  return `${Math.max(1, m)} 分钟`
}

function formatTime(ts: number): string {
  const d = new Date(ts)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

const numInputCls =
  'border-border bg-card-solid/80 focus:border-primary/60 h-8 w-20 rounded-lg border px-2 text-center font-mono text-xs outline-none'

/** 管理后台 · 平台安全与宿主机运行预警面板 */
export function PlatformAlertsTab({
  onOpenNotifySettings,
  onUnackChange,
}: {
  onOpenNotifySettings: () => void
  onUnackChange?: (count: number) => void
}) {
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [savingConfig, setSavingConfig] = useState(false)
  const [testing, setTesting] = useState(false)

  const [config, setConfig] = useState<AlertConfig | null>(null)
  const [mailSwitchOn, setMailSwitchOn] = useState(true)
  const [health, setHealth] = useState<SystemHealth | null>(null)
  const [events, setEvents] = useState<AlertEventItem[]>([])
  const [unackCount, setUnackCount] = useState(0)
  const [stats24h, setStats24h] = useState({ total: 0, critical: 0, warning: 0, info: 0 })

  const loadOverview = useCallback(
    async (silent = false) => {
      if (silent) setRefreshing(true)
      else setLoading(true)
      try {
        const res = await alertApi<AlertOverviewResp>('/api/admin/alerts/overview?limit=60')
        setConfig(res.config)
        setMailSwitchOn(Boolean(res.notifyPrefs?.onPlatformAlert))
        setHealth(res.health)
        setEvents(res.events || [])
        setUnackCount(res.unacknowledgedCount || 0)
        setStats24h(res.stats24h || { total: 0, critical: 0, warning: 0, info: 0 })
        onUnackChange?.(res.unacknowledgedCount || 0)
      } catch (err) {
        toast.error(err instanceof Error ? err.message : '加载平台预警数据失败')
      } finally {
        setLoading(false)
        setRefreshing(false)
      }
    },
    [onUnackChange],
  )

  useEffect(() => {
    void loadOverview()
  }, [loadOverview])

  const handleSaveConfig = async (nextCfg?: AlertConfig) => {
    const payload = nextCfg || config
    if (!payload) return
    setSavingConfig(true)
    try {
      const res = await alertApi<{ config: AlertConfig }>('/api/admin/alerts/config', {
        method: 'PATCH',
        body: JSON.stringify(payload),
      })
      setConfig(res.config)
      toast.success('预警规则与阈值已保存')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存预警配置失败')
    } finally {
      setSavingConfig(false)
    }
  }

  const updateRule = <K extends keyof AlertConfig>(key: K, val: AlertConfig[K], immediateSave = false) => {
    setConfig((prev) => {
      if (!prev) return prev
      const next = { ...prev, [key]: val }
      if (immediateSave) void handleSaveConfig(next)
      return next
    })
  }

  const handleTestAlert = async () => {
    setTesting(true)
    try {
      const res = await alertApi<{ message: string }>('/api/admin/alerts/test', { method: 'POST' })
      toast.success(res.message)
      await loadOverview(true)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '演练预警失败')
    } finally {
      setTesting(false)
    }
  }

  const handleAckOne = async (id: number) => {
    try {
      await alertApi(`/api/admin/alerts/${id}/ack`, { method: 'POST' })
      await loadOverview(true)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '操作失败')
    }
  }

  const handleAckAll = async () => {
    try {
      const res = await alertApi<{ count: number }>('/api/admin/alerts/ack-all', { method: 'POST' })
      toast.success(`已将 ${res.count} 条告警标记为已处理`)
      await loadOverview(true)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '操作失败')
    }
  }

  const handleClearAcked = async () => {
    try {
      const res = await alertApi<{ deleted: number }>('/api/admin/alerts/clear', { method: 'DELETE' })
      toast.success(`已清理 ${res.deleted} 条已处理的历史告警`)
      await loadOverview(true)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '清理失败')
    }
  }

  if (loading || !config) {
    return (
      <div className="glass flex items-center justify-center gap-2 rounded-2xl border py-16 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin" />
        正在加载平台预警监控…
      </div>
    )
  }

  const memPct = health?.memory.usedPercent ?? 0
  const diskPct = health?.disk?.usedPercent ?? 0

  return (
    <div className="space-y-4">
      {/* 邮件总开关未开启时的贴心提醒 */}
      {!mailSwitchOn && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-500/35 bg-amber-500/10 px-4 py-3 text-xs text-amber-800 dark:text-amber-200">
          <span className="flex items-center gap-2">
            <BellOff className="size-4 shrink-0" />
            当前「平台预警提醒」邮件开关已关闭：触发的异常仍会记录在下方列表，但不会发送告警邮件。
          </span>
          <Button variant="outline" size="sm" onClick={onOpenNotifySettings} className="h-7 text-xs">
            去通知开关开启 →
          </Button>
        </div>
      )}

      {/* ==================== 1. 宿主机实时健康监控 ==================== */}
      {health && (
        <section className="glass space-y-4 rounded-2xl border p-4 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="flex items-center gap-2 text-base font-semibold">
                <Activity className="text-primary size-4" />
                宿主机实时运行状态
              </h2>
              <p className="text-muted-foreground mt-0.5 font-mono text-xs">
                {health.hostname} · {health.platform} · Node {health.nodeVersion} · {health.cpuCores} 核 · 已连续运行{' '}
                {formatUptime(health.uptimeSec)}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <Button variant="outline" size="sm" disabled={refreshing} onClick={() => void loadOverview(true)}>
                <RefreshCw className={cn('size-3.5', refreshing && 'animate-spin')} />
                刷新状态
              </Button>
              <Button variant="primary" size="sm" disabled={testing} onClick={handleTestAlert}>
                {testing ? <Loader2 className="animate-spin" /> : <Sparkles />}
                演练测试预警
              </Button>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {/* 内存占用 */}
            <div className="bg-foreground/[0.02] space-y-2 rounded-xl border p-3.5">
              <div className="flex items-center justify-between text-xs">
                <span className="flex items-center gap-1.5 font-medium">
                  <Cpu className="text-primary size-3.5" />
                  系统内存占用（阈值 ≥ {config.highMemoryPercent}%）
                </span>
                <span
                  className={cn(
                    'font-mono font-bold tabular-nums',
                    memPct >= config.highMemoryPercent
                      ? 'text-rose-500'
                      : memPct >= 75
                        ? 'text-amber-500'
                        : 'text-emerald-600 dark:text-emerald-400',
                  )}
                >
                  {memPct}%
                </span>
              </div>
              <div className="bg-foreground/[0.08] h-2 overflow-hidden rounded-full">
                <div
                  className={cn(
                    'h-full rounded-full transition-all',
                    memPct >= config.highMemoryPercent
                      ? 'bg-rose-500'
                      : memPct >= 75
                        ? 'bg-amber-500'
                        : 'bg-emerald-500',
                  )}
                  style={{ width: `${Math.min(100, memPct)}%` }}
                />
              </div>
              <div className="text-muted-foreground flex justify-between font-mono text-[11px]">
                <span>
                  已用 {formatGb(health.memory.usedBytes)} / {formatGb(health.memory.totalBytes)}
                </span>
                <span>轻匣进程 RSS {Math.round(health.memory.processRssBytes / 1024 ** 2)} MB</span>
              </div>
            </div>

            {/* 磁盘空间 */}
            <div className="bg-foreground/[0.02] space-y-2 rounded-xl border p-3.5">
              <div className="flex items-center justify-between text-xs">
                <span className="flex items-center gap-1.5 font-medium">
                  <HardDrive className="size-3.5 text-sky-500" />
                  数据盘剩余空间（阈值 &lt; {(config.lowDiskFreeMb / 1024).toFixed(1)} GB）
                </span>
                {health.disk ? (
                  <span
                    className={cn(
                      'font-mono font-bold tabular-nums',
                      health.disk.freeMb < config.lowDiskFreeMb
                        ? 'text-rose-500'
                        : diskPct >= 85
                          ? 'text-amber-500'
                          : 'text-emerald-600 dark:text-emerald-400',
                    )}
                  >
                    剩 {(health.disk.freeMb / 1024).toFixed(1)} GB
                  </span>
                ) : (
                  <span className="text-muted-foreground text-xs">不支持检测</span>
                )}
              </div>
              <div className="bg-foreground/[0.08] h-2 overflow-hidden rounded-full">
                <div
                  className={cn(
                    'h-full rounded-full transition-all',
                    health.disk && health.disk.freeMb < config.lowDiskFreeMb
                      ? 'bg-rose-500'
                      : diskPct >= 85
                        ? 'bg-amber-500'
                        : 'bg-sky-500',
                  )}
                  style={{ width: `${Math.min(100, diskPct)}%` }}
                />
              </div>
              <div className="text-muted-foreground flex justify-between gap-2 font-mono text-[11px]">
                {health.disk ? (
                  <>
                    <span className="truncate" title={health.disk.path}>
                      路径 {health.disk.path}
                    </span>
                    <span className="shrink-0">
                      总计 {formatGb(health.disk.totalBytes)}（已用 {diskPct}%）
                    </span>
                  </>
                ) : (
                  <span>当前运行环境未暴露磁盘 statfs 信息</span>
                )}
              </div>
            </div>
          </div>
        </section>
      )}

      {/* ==================== 2. 告警事件时间线 ==================== */}
      <section className="glass space-y-4 rounded-2xl border p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-base font-semibold">
              <ShieldAlert className="size-4 text-rose-500" />
              预警事件记录
              {unackCount > 0 && (
                <span className="rounded-full bg-rose-500/15 px-2 py-0.5 text-xs font-semibold text-rose-600 dark:text-rose-400">
                  {unackCount} 条待处理
                </span>
              )}
            </h2>
            <p className="text-muted-foreground mt-0.5 text-xs">
              近 24 小时共触发 {stats24h.total} 次（严重 {stats24h.critical} · 警告 {stats24h.warning} · 通知{' '}
              {stats24h.info}）
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {unackCount > 0 && (
              <Button variant="secondary" size="sm" onClick={handleAckAll} className="h-8 text-xs">
                <CheckCheck className="size-3.5" />
                全部标为已处理
              </Button>
            )}
            {events.some((e) => e.acknowledged) && (
              <Button variant="ghost" size="sm" onClick={handleClearAcked} className="h-8 text-xs">
                <Trash2 className="size-3.5" />
                清理已处理
              </Button>
            )}
          </div>
        </div>

        {events.length === 0 ? (
          <div className="bg-foreground/[0.02] rounded-xl border border-dashed py-10 text-center text-xs text-muted-foreground">
            系统运行平稳，暂未触发任何预警事件。点击右上角「演练测试预警」可验证完整告警链路。
          </div>
        ) : (
          <div className="space-y-2.5">
            {events.map((ev) => {
              const isCritical = ev.severity === 'critical'
              const isWarning = ev.severity === 'warning'
              const Icon = isCritical ? AlertOctagon : isWarning ? AlertTriangle : Info
              return (
                <div
                  key={ev.id}
                  className={cn(
                    'flex flex-wrap items-start justify-between gap-3 rounded-xl border p-3.5 transition-opacity',
                    ev.acknowledged
                      ? 'bg-foreground/[0.015] opacity-65'
                      : isCritical
                        ? 'border-rose-500/35 bg-rose-500/[0.04]'
                        : isWarning
                          ? 'border-amber-500/35 bg-amber-500/[0.04]'
                          : 'bg-foreground/[0.02]',
                  )}
                >
                  <div className="flex min-w-0 flex-1 items-start gap-3">
                    <span
                      className={cn(
                        'mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg',
                        isCritical
                          ? 'bg-rose-500/15 text-rose-500'
                          : isWarning
                            ? 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
                            : 'bg-sky-500/15 text-sky-500',
                      )}
                    >
                      <Icon className="size-4" />
                    </span>
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold">{ev.title}</span>
                        {ev.notified && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/12 px-2 py-0.5 text-[10px] font-medium text-emerald-700 dark:text-emerald-400">
                            <Mail className="size-2.5" />
                            已发邮件
                          </span>
                        )}
                        {ev.acknowledged && (
                          <span className="bg-muted text-muted-foreground rounded-full px-2 py-0.5 text-[10px]">
                            已处理
                          </span>
                        )}
                      </div>
                      <p className="text-muted-foreground text-xs leading-relaxed">{ev.summary}</p>
                      <div className="text-muted-foreground flex flex-wrap items-center gap-3 font-mono text-[11px]">
                        <span>{formatTime(ev.createdAt)}</span>
                        {ev.sourceIp && <span>IP: {ev.sourceIp}</span>}
                        {ev.userEmail && <span>关联用户: {ev.userEmail}</span>}
                      </div>
                    </div>
                  </div>

                  {!ev.acknowledged && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => void handleAckOne(ev.id)}
                      className="h-8 shrink-0 px-2.5 text-xs"
                    >
                      <Check className="size-3.5" />
                      标为已处理
                    </Button>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </section>

      {/* ==================== 3. 预警规则与阈值配置 ==================== */}
      <section className="glass space-y-4 rounded-2xl border p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b pb-4">
          <div className="flex items-center gap-3">
            <Switch
              checked={config.enabled}
              label="启用平台预警监控引擎"
              onChange={(v) => updateRule('enabled', v, true)}
            />
            <div>
              <h2 className="text-base font-semibold">预警规则与阈值配置</h2>
              <p className="text-muted-foreground text-xs">
                实时监测访问日志流与每分钟宿主机巡检，同一规则在冷却期内自动去重防止邮件轰炸。
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <label className="text-muted-foreground flex items-center gap-2 text-xs">
              <span>静默冷却</span>
              <input
                type="number"
                min={1}
                max={1440}
                value={config.cooldownMinutes}
                onChange={(e) => updateRule('cooldownMinutes', Number(e.target.value) || 15)}
                className={numInputCls}
              />
              <span>分钟</span>
            </label>
            <Button variant="primary" size="sm" disabled={savingConfig} onClick={() => void handleSaveConfig()}>
              {savingConfig ? <Loader2 className="animate-spin" /> : <Save />}
              保存阈值配置
            </Button>
          </div>
        </div>

        <div className={cn('grid grid-cols-1 gap-3 md:grid-cols-2', !config.enabled && 'pointer-events-none opacity-55')}>
          {/* 规则 1：5xx 错误激增 */}
          <div className="bg-foreground/[0.02] space-y-2.5 rounded-xl border p-4">
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-2 text-sm font-semibold">
                <AlertOctagon className="size-4 text-rose-500" />
                服务端 5xx 异常激增
              </span>
              <Switch
                checked={config.error5xxEnabled}
                label="服务端 5xx 异常激增"
                onChange={(v) => updateRule('error5xxEnabled', v, true)}
              />
            </div>
            <div className="text-muted-foreground flex flex-wrap items-center gap-1.5 text-xs">
              <span>滑动窗口</span>
              <input
                type="number"
                min={1}
                max={60}
                value={config.error5xxWindowMinutes}
                onChange={(e) => updateRule('error5xxWindowMinutes', Number(e.target.value) || 5)}
                className={numInputCls}
              />
              <span>分钟内 5xx 报错 ≥</span>
              <input
                type="number"
                min={1}
                max={500}
                value={config.error5xxThreshold}
                onChange={(e) => updateRule('error5xxThreshold', Number(e.target.value) || 5)}
                className={numInputCls}
              />
              <span>次时预警</span>
            </div>
          </div>

          {/* 规则 2：单 IP 鉴权失败 / 爆破 */}
          <div className="bg-foreground/[0.02] space-y-2.5 rounded-xl border p-4">
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-2 text-sm font-semibold">
                <ShieldAlert className="size-4 text-amber-500" />
                鉴权失败 / 疑似爆破探测
              </span>
              <Switch
                checked={config.authBruteforceEnabled}
                label="鉴权失败检测"
                onChange={(v) => updateRule('authBruteforceEnabled', v, true)}
              />
            </div>
            <div className="text-muted-foreground flex flex-wrap items-center gap-1.5 text-xs">
              <span>单 IP</span>
              <input
                type="number"
                min={1}
                max={60}
                value={config.authBruteforceWindowMinutes}
                onChange={(e) => updateRule('authBruteforceWindowMinutes', Number(e.target.value) || 5)}
                className={numInputCls}
              />
              <span>分钟内 401/403/429 ≥</span>
              <input
                type="number"
                min={2}
                max={500}
                value={config.authBruteforceThreshold}
                onChange={(e) => updateRule('authBruteforceThreshold', Number(e.target.value) || 10)}
                className={numInputCls}
              />
              <span>次时预警</span>
            </div>
          </div>

          {/* 规则 3：单 IP 高频刷接口 */}
          <div className="bg-foreground/[0.02] space-y-2.5 rounded-xl border p-4">
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-2 text-sm font-semibold">
                <Zap className="text-primary size-4" />
                单 IP 异常高频突发流量
              </span>
              <Switch
                checked={config.ipSpikeEnabled}
                label="单 IP 高频请求检测"
                onChange={(v) => updateRule('ipSpikeEnabled', v, true)}
              />
            </div>
            <div className="text-muted-foreground flex flex-wrap items-center gap-1.5 text-xs">
              <span>单 IP</span>
              <input
                type="number"
                min={1}
                max={30}
                value={config.ipSpikeWindowMinutes}
                onChange={(e) => updateRule('ipSpikeWindowMinutes', Number(e.target.value) || 1)}
                className={numInputCls}
              />
              <span>分钟内请求 ≥</span>
              <input
                type="number"
                min={10}
                max={5000}
                value={config.ipSpikeThreshold}
                onChange={(e) => updateRule('ipSpikeThreshold', Number(e.target.value) || 120)}
                className={numInputCls}
              />
              <span>次时预警</span>
            </div>
          </div>

          {/* 规则 4：主机内存占用过高 */}
          <div className="bg-foreground/[0.02] space-y-2.5 rounded-xl border p-4">
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-2 text-sm font-semibold">
                <Cpu className="size-4 text-rose-500" />
                宿主机内存占用过高
              </span>
              <Switch
                checked={config.highMemoryEnabled}
                label="宿主机内存预警"
                onChange={(v) => updateRule('highMemoryEnabled', v, true)}
              />
            </div>
            <div className="text-muted-foreground flex flex-wrap items-center gap-1.5 text-xs">
              <span>系统内存使用率 ≥</span>
              <input
                type="number"
                min={50}
                max={99}
                value={config.highMemoryPercent}
                onChange={(e) => updateRule('highMemoryPercent', Number(e.target.value) || 90)}
                className={numInputCls}
              />
              <span>% 时触发严重预警</span>
            </div>
          </div>

          {/* 规则 5：磁盘剩余空间不足 */}
          <div className="bg-foreground/[0.02] space-y-2.5 rounded-xl border p-4">
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-2 text-sm font-semibold">
                <HardDrive className="size-4 text-sky-500" />
                数据盘剩余空间不足
              </span>
              <Switch
                checked={config.lowDiskEnabled}
                label="磁盘空间不足预警"
                onChange={(v) => updateRule('lowDiskEnabled', v, true)}
              />
            </div>
            <div className="text-muted-foreground flex flex-wrap items-center gap-1.5 text-xs">
              <span>磁盘可用空间低于</span>
              <input
                type="number"
                min={128}
                max={1048576}
                step={256}
                value={config.lowDiskFreeMb}
                onChange={(e) => updateRule('lowDiskFreeMb', Number(e.target.value) || 2048)}
                className={numInputCls}
              />
              <span>MB（约 {(config.lowDiskFreeMb / 1024).toFixed(1)} GB）时预警</span>
            </div>
          </div>

          {/* 规则 6：服务启动/异常重启通知 */}
          <div className="bg-foreground/[0.02] space-y-2.5 rounded-xl border p-4">
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-2 text-sm font-semibold">
                <Power className="size-4 text-emerald-500" />
                服务启动 / 重启邮件通知
              </span>
              <Switch
                checked={config.serverStartupEnabled}
                label="服务启动重启通知"
                onChange={(v) => updateRule('serverStartupEnabled', v, true)}
              />
            </div>
            <p className="text-muted-foreground text-xs leading-relaxed">
              开启后，每当 Win10 后端服务重新启动并初始化完成，自动向管理员发送一封上线通知邮件，方便及时察觉断电或进程异常重启。
            </p>
          </div>
        </div>
      </section>
    </div>
  )
}
