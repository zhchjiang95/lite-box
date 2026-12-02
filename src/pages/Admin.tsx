import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { Link } from 'react-router'
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  Bell,
  CalendarClock,
  CheckCircle2,
  Clock3,
  History,
  Loader2,
  LogIn,
  LogOut,
  Mail,
  RefreshCw,
  Search,
  Send,
  Shield,
  ShieldAlert,
  ShieldCheck,
  ShieldOff,
  Trash2,
  UserPlus,
  Users,
  XCircle,
} from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/field'
import { Segmented } from '@/components/ui/segmented'
import { cn } from '@/lib/utils'
import { apiSendTestEmail, useAuth, type MailStatus } from '@/stores/auth'
import { AccessLogsTab } from './admin/AccessLogsTab'
import { PlatformAlertsTab } from './admin/PlatformAlertsTab'

interface AdminOverviewStats {
  totalUsers: number
  adminUsers: number
  todayNewUsers: number
  activeSessions: number
  mailSent7d: number
  mailFailed7d: number
  unacknowledgedAlerts?: number
}

interface AdminUserRow {
  id: number
  email: string
  nickname: string
  role: 'admin' | 'user' | string
  emailVerified: boolean
  createdAt: number
  updatedAt: number
  lastLoginAt: number | null
  activeSessions: number
  mailCount: number
}

interface AdminNotifyPrefs {
  notifyEmail: string
  onUserRegister: boolean
  onPlatformAlert: boolean
  onCountdownDigest: boolean
  onMailFailure: boolean
}

interface NotificationLogItem {
  id: number
  userId: number | null
  recipient: string
  kind: string
  subject: string
  provider: string
  status: string
  providerMsgId: string
  errorMessage: string
  createdAt: number
}

type AdminTab = 'users' | 'accessLogs' | 'alerts' | 'notifications' | 'logs'

/** 封装带 Cookie 的管理后台 JSON 请求 */
async function adminApi<T>(url: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(url, {
    credentials: 'include',
    headers: {
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init.headers || {}),
    },
    ...init,
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    throw new Error(data?.message || `请求失败（HTTP ${res.status}）`)
  }
  return data as T
}

/** 格式化完整本地时间 YYYY-MM-DD HH:mm:ss */
function formatDateTime(ts: number | null | undefined): string {
  if (!ts) return '从未登录'
  const d = new Date(ts)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

/** 格式化相对时间 */
function formatRelative(ts: number | null | undefined): string {
  if (!ts) return ''
  const diff = Date.now() - ts
  if (diff < 60_000) return '刚刚'
  if (diff < 3600_000) return `${Math.floor(diff / 60_000)} 分钟前`
  if (diff < 86400_000) return `${Math.floor(diff / 3600_000)} 小时前`
  const days = Math.floor(diff / 86400_000)
  return days <= 30 ? `${days} 天前` : `${Math.floor(days / 30)} 个月前`
}

/** 将发信日志 kind 翻译为可读中文徽章 */
function formatLogKind(kind: string): { label: string; cls: string } {
  if (kind.startsWith('countdown:test:')) {
    return { label: '倒数日测试', cls: 'bg-teal-500/15 text-teal-600 dark:text-teal-400' }
  }
  if (kind.startsWith('countdown:')) {
    return { label: '倒数日提醒', cls: 'bg-violet-500/15 text-violet-600 dark:text-violet-400' }
  }
  if (kind.startsWith('admin:countdown:')) {
    return { label: '倒数日抄送', cls: 'bg-sky-500/15 text-sky-600 dark:text-sky-400' }
  }
  const map: Record<string, { label: string; cls: string }> = {
    'code:register': { label: '注册验证码', cls: 'bg-sky-500/12 text-sky-600 dark:text-sky-400' },
    'code:login': { label: '登录验证码', cls: 'bg-cyan-500/12 text-cyan-600 dark:text-cyan-400' },
    'code:reset': { label: '重置密码', cls: 'bg-amber-500/12 text-amber-600 dark:text-amber-400' },
    'admin:register': { label: '新用户提醒', cls: 'bg-indigo-500/15 text-indigo-600 dark:text-indigo-400' },
    'admin:alert': { label: '平台预警', cls: 'bg-rose-500/15 text-rose-600 dark:text-rose-400' },
    test: { label: '测试发信', cls: 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-400' },
  }
  return map[kind] || { label: kind || '系统通知', cls: 'bg-muted text-muted-foreground' }
}

/** 管理员控制台页面（用户信息查看、通知开关管理、发信审计日志） */
export default function AdminPage() {
  const authInitialized = useAuth((s) => s.initialized)
  const authAvailable = useAuth((s) => s.available)
  const authUser = useAuth((s) => s.user)
  const openAuthModal = useAuth((s) => s.openModal)

  const [tab, setTab] = useState<AdminTab>('users')
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)

  // 概览与基础数据
  const [stats, setStats] = useState<AdminOverviewStats | null>(null)
  const [unackAlerts, setUnackAlerts] = useState(0)
  const [mailStatus, setMailStatus] = useState<MailStatus | null>(null)
  const [allowRegister, setAllowRegister] = useState(true)
  const [users, setUsers] = useState<AdminUserRow[]>([])
  const [userQuery, setUserQuery] = useState('')
  const [actionBusyId, setActionBusyId] = useState<number | null>(null)

  // 通知开关与接收邮箱
  const [notifyPrefs, setNotifyPrefs] = useState<AdminNotifyPrefs>({
    notifyEmail: '',
    onUserRegister: true,
    onPlatformAlert: true,
    onCountdownDigest: false,
    onMailFailure: true,
  })
  const [notifyEmailInput, setNotifyEmailInput] = useState('')
  const [resolvedRecipients, setResolvedRecipients] = useState<string[]>([])
  const [savingNotify, setSavingNotify] = useState(false)
  const [sendingTest, setSendingTest] = useState(false)

  // 发信审计日志
  const [logs, setLogs] = useState<NotificationLogItem[]>([])

  const isAdmin = Boolean(authUser && authUser.role === 'admin')

  const loadAll = useCallback(
    async (queryText = '', silent = false) => {
      if (!isAdmin) return
      if (silent) setRefreshing(true)
      else setLoading(true)

      try {
        const qParam = queryText.trim() ? `?q=${encodeURIComponent(queryText.trim())}` : ''
        const [ov, userRes, logRes] = await Promise.all([
          adminApi<{
            stats: AdminOverviewStats
            allowRegister: boolean
            mail: MailStatus
            notifyPrefs: AdminNotifyPrefs
            resolvedRecipients: string[]
          }>('/api/admin/overview'),
          adminApi<{ users: AdminUserRow[] }>(`/api/admin/users${qParam}`),
          adminApi<{ logs: NotificationLogItem[] }>('/api/admin/notifications/logs?limit=50'),
        ])
        setStats(ov.stats)
        setUnackAlerts(ov.stats?.unacknowledgedAlerts ?? 0)
        setAllowRegister(ov.allowRegister)
        setMailStatus(ov.mail)
        setNotifyPrefs(ov.notifyPrefs)
        setNotifyEmailInput(ov.notifyPrefs.notifyEmail)
        setResolvedRecipients(ov.resolvedRecipients || [])
        setUsers(userRes.users)
        setLogs(logRes.logs)
      } catch (err) {
        toast.error(err instanceof Error ? err.message : '加载管理数据失败')
      } finally {
        setLoading(false)
        setRefreshing(false)
      }
    },
    [isAdmin],
  )

  useEffect(() => {
    if (isAdmin) {
      void loadAll()
    } else if (authInitialized) {
      setLoading(false)
    }
  }, [isAdmin, authInitialized, loadAll])

  /** 切换单个通知开关（实时持久化到 SQLite） */
  const handleToggleNotify = async (key: keyof Omit<AdminNotifyPrefs, 'notifyEmail'>, value: boolean) => {
    const prev = notifyPrefs
    setNotifyPrefs({ ...prev, [key]: value })
    try {
      const res = await adminApi<{ settings: AdminNotifyPrefs; resolvedRecipients: string[] }>(
        '/api/admin/notifications/settings',
        {
          method: 'PATCH',
          body: JSON.stringify({ [key]: value }),
        },
      )
      setNotifyPrefs(res.settings)
      setResolvedRecipients(res.resolvedRecipients || [])
      toast.success(value ? '已开启该通知提醒' : '已关闭该通知提醒')
    } catch (err) {
      setNotifyPrefs(prev)
      toast.error(err instanceof Error ? err.message : '保存开关失败')
    }
  }

  /** 保存自定义通知接收邮箱 */
  const handleSaveNotifyEmail = async (e: FormEvent) => {
    e.preventDefault()
    setSavingNotify(true)
    try {
      const res = await adminApi<{ settings: AdminNotifyPrefs; resolvedRecipients: string[] }>(
        '/api/admin/notifications/settings',
        {
          method: 'PATCH',
          body: JSON.stringify({ notifyEmail: notifyEmailInput.trim() }),
        },
      )
      setNotifyPrefs(res.settings)
      setNotifyEmailInput(res.settings.notifyEmail)
      setResolvedRecipients(res.resolvedRecipients || [])
      toast.success(res.settings.notifyEmail ? '通知接收邮箱已保存' : '已恢复默认发送到所有管理员邮箱')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存失败')
    } finally {
      setSavingNotify(false)
    }
  }

  /** 发送测试通知邮件 */
  const handleTestEmail = async () => {
    setSendingTest(true)
    try {
      const target = resolvedRecipients[0] || authUser?.email || ''
      const res = await apiSendTestEmail(target)
      toast.success(res.message)
      void loadAll(userQuery, true)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '测试发信失败')
    } finally {
      setSendingTest(false)
    }
  }

  /** 切换用户角色 */
  const handleToggleRole = async (target: AdminUserRow) => {
    const nextRole = target.role === 'admin' ? 'user' : 'admin'
    const label = nextRole === 'admin' ? '设为管理员' : '取消管理员权限'
    if (!window.confirm(`确认将「${target.nickname}（${target.email}）」${label}吗？`)) return
    setActionBusyId(target.id)
    try {
      await adminApi(`/api/admin/users/${target.id}/role`, {
        method: 'PATCH',
        body: JSON.stringify({ role: nextRole }),
      })
      toast.success(`已将 ${target.nickname} ${label}`)
      await loadAll(userQuery, true)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '操作失败')
    } finally {
      setActionBusyId(null)
    }
  }

  /** 强制用户下线 */
  const handleRevokeSessions = async (target: AdminUserRow) => {
    if (!window.confirm(`确认强制「${target.nickname}」的所有在线设备下线吗？`)) return
    setActionBusyId(target.id)
    try {
      const res = await adminApi<{ revokedSessions: number }>(`/api/admin/users/${target.id}/revoke`, {
        method: 'POST',
      })
      toast.success(`已吊销 ${res.revokedSessions} 个登录会话`)
      await loadAll(userQuery, true)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '操作失败')
    } finally {
      setActionBusyId(null)
    }
  }

  /** 删除用户 */
  const handleDeleteUser = async (target: AdminUserRow) => {
    if (
      !window.confirm(
        `确定要永久删除用户「${target.nickname}（${target.email}）」吗？此操作不可恢复。`,
      )
    ) {
      return
    }
    setActionBusyId(target.id)
    try {
      await adminApi(`/api/admin/users/${target.id}`, { method: 'DELETE' })
      toast.success(`已删除用户 ${target.nickname}`)
      await loadAll(userQuery, true)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '删除失败')
    } finally {
      setActionBusyId(null)
    }
  }

  const handleSearchUsers = (e: FormEvent) => {
    e.preventDefault()
    void loadAll(userQuery, true)
  }

  // ==================== 权限拦截视图 ====================
  if (!authInitialized || (isAdmin && loading)) {
    return (
      <div className="mx-auto flex min-h-[60vh] max-w-5xl items-center justify-center px-4">
        <div className="text-muted-foreground flex items-center gap-2 text-sm">
          <Loader2 className="size-4 animate-spin" />
          正在加载管理后台…
        </div>
      </div>
    )
  }

  if (!authAvailable) {
    return (
      <div className="mx-auto max-w-xl px-4 py-16 text-center">
        <div className="glass mx-auto space-y-4 rounded-2xl border p-8">
          <ShieldAlert className="text-amber-500 mx-auto size-10" />
          <h1 className="text-lg font-bold">后端账号服务未启用</h1>
          <p className="text-muted-foreground text-sm">
            管理后台需要配合轻匣独立 Node.js 后端（Node ≥ 22.5 + SQLite）运行。
          </p>
          <Link to="/" className="text-primary inline-flex items-center gap-1.5 text-sm font-medium hover:underline">
            <ArrowLeft className="size-4" />
            返回首页
          </Link>
        </div>
      </div>
    )
  }

  if (!authUser) {
    return (
      <div className="mx-auto max-w-xl px-4 py-16 text-center">
        <div className="glass mx-auto space-y-4 rounded-2xl border p-8">
          <Shield className="text-primary mx-auto size-10" />
          <h1 className="text-lg font-bold">请先登录管理员账号</h1>
          <p className="text-muted-foreground text-sm">
            管理后台仅对站点管理员开放，请登录后查看用户信息与配置通知开关。
          </p>
          <div className="flex items-center justify-center gap-3 pt-1">
            <Button variant="primary" onClick={() => openAuthModal('login')}>
              <LogIn />
              立即登录
            </Button>
            <Link to="/" className="text-muted-foreground hover:text-foreground text-sm">
              返回首页
            </Link>
          </div>
        </div>
      </div>
    )
  }

  if (!isAdmin) {
    return (
      <div className="mx-auto max-w-xl px-4 py-16 text-center">
        <div className="glass mx-auto space-y-4 rounded-2xl border p-8">
          <ShieldOff className="text-rose-500 mx-auto size-10" />
          <h1 className="text-lg font-bold">当前账号无管理员权限</h1>
          <p className="text-muted-foreground text-sm">
            当前登录账号为 <strong>{authUser.email}</strong>（普通用户），仅站点管理员可访问此页面。
          </p>
          <Link to="/" className="text-primary inline-flex items-center gap-1.5 text-sm font-medium hover:underline">
            <ArrowLeft className="size-4" />
            返回首页
          </Link>
        </div>
      </div>
    )
  }

  // ==================== 管理员后台主体 ====================
  const notifyItems: {
    key: keyof Omit<AdminNotifyPrefs, 'notifyEmail'>
    title: string
    desc: string
    badge: string
    badgeCls: string
    icon: typeof UserPlus
  }[] = [
    {
      key: 'onUserRegister',
      title: '新用户注册提醒',
      desc: '有新成员通过邮箱验证码完成账号注册时，立即向管理员发送包含昵称、邮箱、注册时间与来源 IP 的提醒邮件。',
      badge: '实时生效',
      badgeCls: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400',
      icon: UserPlus,
    },
    {
      key: 'onPlatformAlert',
      title: '平台预警提醒',
      desc: '后续接入站点监控、定时巡检或第三方平台预警规则时，触发异常即通过此开关向管理员推送邮件告警。',
      badge: '预警总开关',
      badgeCls: 'bg-indigo-500/15 text-indigo-600 dark:text-indigo-400',
      icon: AlertTriangle,
    },
    {
      key: 'onCountdownDigest',
      title: '倒数日与日程到期抄送',
      desc: '后续上线倒数日与重要纪念日功能时，开启后将同步向管理员邮箱抄送汇总提醒。',
      badge: '日程抄送',
      badgeCls: 'bg-sky-500/15 text-sky-600 dark:text-sky-400',
      icon: CalendarClock,
    },
    {
      key: 'onMailFailure',
      title: '发信失败与系统异常告警',
      desc: '记录并关注发信驱动（Resend / SMTP）的投递异常，后续系统健康巡检将优先按此开关告警。',
      badge: '系统运维',
      badgeCls: 'bg-amber-500/15 text-amber-600 dark:text-amber-400',
      icon: ShieldAlert,
    },
  ]

  return (
    <div className="mx-auto w-full max-w-6xl space-y-6 px-4 py-6 sm:px-6 lg:py-8">
      {/* 顶部标题栏 */}
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="from-primary flex size-9 items-center justify-center rounded-xl bg-gradient-to-br to-cyan-500 text-white shadow-sm">
              <ShieldCheck className="size-5" />
            </span>
            <h1 className="text-xl font-bold tracking-tight sm:text-2xl">管理员控制台</h1>
            <span className="bg-primary/15 text-primary inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium">
              <Shield className="size-3" />
              {authUser.nickname} · 管理员
            </span>
          </div>
          <p className="text-muted-foreground text-xs sm:text-sm">
            管理已注册用户、配置管理员各类邮件提醒开关，并审计近期邮件投递记录。
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={refreshing}
            onClick={() => void loadAll(userQuery, true)}
          >
            <RefreshCw className={cn('size-3.5', refreshing && 'animate-spin')} />
            刷新数据
          </Button>
          <Button variant="primary" size="sm" disabled={sendingTest || !mailStatus?.configured} onClick={handleTestEmail}>
            {sendingTest ? <Loader2 className="animate-spin" /> : <Send />}
            发送测试邮件
          </Button>
        </div>
      </header>

      {/* 4 格数据概览 */}
      <section className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="glass rounded-2xl border p-4">
          <div className="text-muted-foreground flex items-center justify-between text-xs">
            <span>注册用户总数</span>
            <Users className="text-primary size-4" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-2xl font-bold tabular-nums">{stats?.totalUsers ?? 0}</span>
            <span className="text-xs text-emerald-600 dark:text-emerald-400">
              今日 +{stats?.todayNewUsers ?? 0}
            </span>
          </div>
          <p className="text-muted-foreground mt-1 text-[11px]">
            管理员 {stats?.adminUsers ?? 0} 位 · 自助注册{allowRegister ? '已开放' : '已关闭'}
          </p>
        </div>

        <div className="glass rounded-2xl border p-4">
          <div className="text-muted-foreground flex items-center justify-between text-xs">
            <span>当前有效会话</span>
            <Activity className="size-4 text-emerald-500" />
          </div>
          <div className="mt-2 text-2xl font-bold tabular-nums">{stats?.activeSessions ?? 0}</div>
          <p className="text-muted-foreground mt-1 text-[11px]">跨设备未过期 HttpOnly 会话</p>
        </div>

        <div className="glass rounded-2xl border p-4">
          <div className="text-muted-foreground flex items-center justify-between text-xs">
            <span>近 7 天邮件投递</span>
            <Mail className="size-4 text-sky-500" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-2xl font-bold tabular-nums">{stats?.mailSent7d ?? 0}</span>
            <span className="text-muted-foreground text-xs">成功</span>
            {(stats?.mailFailed7d ?? 0) > 0 && (
              <span className="text-xs text-rose-500">{stats?.mailFailed7d} 失败</span>
            )}
          </div>
          <p className="text-muted-foreground mt-1 text-[11px]">含验证码、注册提醒与测试发信</p>
        </div>

        <div className="glass rounded-2xl border p-4">
          <div className="text-muted-foreground flex items-center justify-between text-xs">
            <span>发信驱动状态</span>
            <Bell className="size-4 text-amber-500" />
          </div>
          <div className="mt-2 flex items-center gap-2">
            <span className="text-lg font-bold uppercase">{mailStatus?.provider || 'console'}</span>
            <span
              className={cn(
                'rounded-full px-2 py-0.5 text-[11px] font-medium',
                mailStatus?.configured
                  ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                  : 'bg-amber-500/15 text-amber-600 dark:text-amber-400',
              )}
            >
              {mailStatus?.configured ? '已就绪' : '待配置'}
            </span>
          </div>
          <p className="text-muted-foreground mt-1 truncate text-[11px]">
            {mailStatus?.fromEmail || '未指定发件人邮箱'}
          </p>
        </div>
      </section>

      {/* 功能选项卡 */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Segmented
          value={tab}
          onChange={(v) => setTab(v as AdminTab)}
          options={[
            { value: 'users', label: `用户管理 (${users.length})` },
            { value: 'accessLogs', label: '访问日志' },
            {
              value: 'alerts',
              label: unackAlerts > 0 ? `平台预警 (${unackAlerts})` : '平台预警',
            },
            { value: 'notifications', label: '通知开关' },
            { value: 'logs', label: `发信日志 (${logs.length})` },
          ]}
        />
      </div>

      {/* ==================== Tab 1: 用户管理 ==================== */}
      {tab === 'users' && (
        <section className="glass space-y-4 rounded-2xl border p-4 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold">已注册用户列表</h2>
              <p className="text-muted-foreground text-xs">
                查看所有用户的邮箱、注册时间、最近登录时间、在线设备数及发信次数。
              </p>
            </div>
            <form onSubmit={handleSearchUsers} className="flex items-center gap-2">
              <div className="relative">
                <Search className="text-muted-foreground pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2" />
                <input
                  type="text"
                  value={userQuery}
                  onChange={(e) => setUserQuery(e.target.value)}
                  placeholder="搜索昵称或邮箱…"
                  className="border-border bg-card-solid/70 focus:border-primary/60 h-9 w-52 rounded-xl border pr-3 pl-8 text-xs outline-none sm:w-64"
                />
              </div>
              <Button type="submit" variant="secondary" size="sm" className="h-9">
                搜索
              </Button>
            </form>
          </div>

          {users.length === 0 ? (
            <div className="text-muted-foreground py-12 text-center text-sm">没有匹配的用户记录</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[760px] text-left text-sm">
                <thead>
                  <tr className="text-muted-foreground border-b text-xs">
                    <th className="pb-3 font-medium">用户信息</th>
                    <th className="pb-3 font-medium">角色</th>
                    <th className="pb-3 font-medium">注册时间</th>
                    <th className="pb-3 font-medium">最近登录</th>
                    <th className="pb-3 font-medium">活跃/收信</th>
                    <th className="pb-3 text-right font-medium">管理操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {users.map((u) => {
                    const isSelf = u.id === authUser.id
                    const busy = actionBusyId === u.id
                    return (
                      <tr key={u.id} className="hover:bg-foreground/[0.02] transition-colors">
                        <td className="py-3.5 pr-4">
                          <div className="flex items-center gap-3">
                            <span
                              className={cn(
                                'flex size-9 shrink-0 items-center justify-center rounded-xl text-sm font-bold text-white',
                                u.role === 'admin'
                                  ? 'from-primary bg-gradient-to-br to-cyan-500'
                                  : 'bg-foreground/20 text-foreground',
                              )}
                            >
                              {u.nickname.slice(0, 1).toUpperCase()}
                            </span>
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5 font-medium">
                                <span className="truncate">{u.nickname}</span>
                                {isSelf && (
                                  <span className="bg-foreground/[0.08] text-muted-foreground rounded px-1.5 py-0.5 text-[10px]">
                                    当前账号
                                  </span>
                                )}
                              </div>
                              <div className="text-muted-foreground flex items-center gap-1 text-xs">
                                <span className="truncate">{u.email}</span>
                                {u.emailVerified && <CheckCircle2 className="size-3 shrink-0 text-emerald-500" />}
                              </div>
                            </div>
                          </div>
                        </td>

                        <td className="py-3.5 pr-4">
                          {u.role === 'admin' ? (
                            <span className="bg-primary/15 text-primary inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium">
                              <Shield className="size-3" />
                              管理员
                            </span>
                          ) : (
                            <span className="bg-muted text-muted-foreground inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium">
                              普通用户
                            </span>
                          )}
                        </td>

                        <td className="py-3.5 pr-4">
                          <div className="font-mono text-xs tabular-nums">{formatDateTime(u.createdAt)}</div>
                          <div className="text-muted-foreground mt-0.5 text-[11px]">
                            {formatRelative(u.createdAt)}
                          </div>
                        </td>

                        <td className="py-3.5 pr-4">
                          <div className="font-mono text-xs tabular-nums">{formatDateTime(u.lastLoginAt)}</div>
                          {u.lastLoginAt && (
                            <div className="text-muted-foreground mt-0.5 text-[11px]">
                              {formatRelative(u.lastLoginAt)}
                            </div>
                          )}
                        </td>

                        <td className="py-3.5 pr-4">
                          <div className="text-xs tabular-nums">
                            <span className="text-emerald-600 dark:text-emerald-400 font-medium">
                              {u.activeSessions}
                            </span>{' '}
                            设备在线
                          </div>
                          <div className="text-muted-foreground mt-0.5 text-[11px] tabular-nums">
                            累计邮件 {u.mailCount} 封
                          </div>
                        </td>

                        <td className="py-3.5 text-right">
                          {isSelf ? (
                            <span className="text-muted-foreground text-xs">受保护</span>
                          ) : (
                            <div className="inline-flex items-center justify-end gap-1.5">
                              <Button
                                variant="outline"
                                size="sm"
                                disabled={busy}
                                onClick={() => void handleToggleRole(u)}
                                className="h-7 px-2 text-xs"
                              >
                                {u.role === 'admin' ? '取消管理员' : '设为管理员'}
                              </Button>
                              {u.activeSessions > 0 && (
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  disabled={busy}
                                  onClick={() => void handleRevokeSessions(u)}
                                  title="强制下线该用户所有设备"
                                  className="h-7 px-2 text-xs"
                                >
                                  <LogOut className="size-3.5" />
                                </Button>
                              )}
                              <Button
                                variant="danger"
                                size="sm"
                                disabled={busy}
                                onClick={() => void handleDeleteUser(u)}
                                title="删除该用户"
                                className="h-7 px-2 text-xs"
                              >
                                <Trash2 className="size-3.5" />
                              </Button>
                            </div>
                          )}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* ==================== Tab: 访问日志 ==================== */}
      {tab === 'accessLogs' && <AccessLogsTab />}

      {/* ==================== Tab: 平台预警 ==================== */}
      {tab === 'alerts' && (
        <PlatformAlertsTab
          onOpenNotifySettings={() => setTab('notifications')}
          onUnackChange={setUnackAlerts}
        />
      )}

      {/* ==================== Tab 2: 通知开关配置 ==================== */}
      {tab === 'notifications' && (
        <section className="space-y-4">
          {/* 接收邮箱配置卡 */}
          <div className="glass space-y-3 rounded-2xl border p-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold">管理员通知接收邮箱</h2>
                <p className="text-muted-foreground mt-0.5 text-xs">
                  留空时默认自动发送到所有管理员的账号邮箱；也可指定一个或多个独立收件邮箱（用英文逗号分隔）。
                </p>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={sendingTest || !mailStatus?.configured}
                onClick={handleTestEmail}
              >
                {sendingTest ? <Loader2 className="animate-spin" /> : <Send />}
                发一封测试通知
              </Button>
            </div>

            <form onSubmit={handleSaveNotifyEmail} className="flex flex-wrap items-center gap-2.5">
              <input
                type="text"
                value={notifyEmailInput}
                onChange={(e) => setNotifyEmailInput(e.target.value)}
                placeholder={`默认使用管理员邮箱（${authUser.email}）`}
                className="border-border bg-card-solid/70 focus:border-primary/60 h-10 min-w-[260px] flex-1 rounded-xl border px-3 text-sm outline-none"
              />
              <Button type="submit" variant="primary" disabled={savingNotify}>
                {savingNotify ? <Loader2 className="animate-spin" /> : '保存接收邮箱'}
              </Button>
            </form>

            <div className="text-muted-foreground flex flex-wrap items-center gap-1.5 text-xs">
              <span>当前生效收件人：</span>
              {resolvedRecipients.length > 0 ? (
                resolvedRecipients.map((addr) => (
                  <span
                    key={addr}
                    className="bg-foreground/[0.06] text-foreground rounded-md px-2 py-0.5 font-mono text-[11px]"
                  >
                    {addr}
                  </span>
                ))
              ) : (
                <span className="text-amber-600 dark:text-amber-400">暂无可用收件人</span>
              )}
            </div>
          </div>

          {/* 各类通知开关卡片网格 */}
          <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2">
            {notifyItems.map((item) => {
              const Icon = item.icon
              const checked = notifyPrefs[item.key]
              return (
                <div
                  key={item.key}
                  className={cn(
                    'glass flex items-start justify-between gap-4 rounded-2xl border p-4 transition-colors',
                    checked && 'border-primary/35',
                  )}
                >
                  <div className="flex items-start gap-3">
                    <span
                      className={cn(
                        'mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-xl',
                        checked
                          ? 'bg-primary/15 text-primary'
                          : 'bg-foreground/[0.06] text-muted-foreground',
                      )}
                    >
                      <Icon className="size-4" />
                    </span>
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold">{item.title}</span>
                        <span className={cn('rounded-full px-2 py-0.5 text-[10px] font-medium', item.badgeCls)}>
                          {item.badge}
                        </span>
                      </div>
                      <p className="text-muted-foreground text-xs leading-relaxed">{item.desc}</p>
                    </div>
                  </div>
                  <Switch
                    checked={checked}
                    label={item.title}
                    onChange={(v) => void handleToggleNotify(item.key, v)}
                  />
                </div>
              )
            })}
          </div>
        </section>
      )}

      {/* ==================== Tab 3: 发信审计日志 ==================== */}
      {tab === 'logs' && (
        <section className="glass space-y-4 rounded-2xl border p-4 sm:p-5">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="flex items-center gap-2 text-base font-semibold">
                <History className="text-primary size-4" />
                近期邮件投递审计日志
              </h2>
              <p className="text-muted-foreground text-xs">
                展示最近 50 封由轻匣发出的验证码、注册提醒、测试通知与预警邮件记录。
              </p>
            </div>
            <Button variant="ghost" size="sm" onClick={() => void loadAll(userQuery, true)}>
              <RefreshCw className={cn('size-3.5', refreshing && 'animate-spin')} />
              刷新
            </Button>
          </div>

          {logs.length === 0 ? (
            <div className="text-muted-foreground py-12 text-center text-sm">暂无发信记录</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[740px] text-left text-xs">
                <thead>
                  <tr className="text-muted-foreground border-b">
                    <th className="pb-2.5 font-medium">发送时间</th>
                    <th className="pb-2.5 font-medium">类型</th>
                    <th className="pb-2.5 font-medium">收件人</th>
                    <th className="pb-2.5 font-medium">邮件主题</th>
                    <th className="pb-2.5 font-medium">通道</th>
                    <th className="pb-2.5 text-right font-medium">状态</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {logs.map((log) => {
                    const meta = formatLogKind(log.kind)
                    const ok = log.status === 'sent'
                    return (
                      <tr key={log.id} className="hover:bg-foreground/[0.02]">
                        <td className="py-3 pr-3 font-mono whitespace-nowrap tabular-nums">
                          <span className="inline-flex items-center gap-1 text-muted-foreground">
                            <Clock3 className="size-3" />
                            {formatDateTime(log.createdAt)}
                          </span>
                        </td>
                        <td className="py-3 pr-3 whitespace-nowrap">
                          <span className={cn('rounded-full px-2 py-0.5 text-[11px] font-medium', meta.cls)}>
                            {meta.label}
                          </span>
                        </td>
                        <td className="py-3 pr-3 font-mono">{log.recipient}</td>
                        <td className="max-w-[260px] truncate py-3 pr-3" title={log.subject}>
                          {log.subject}
                        </td>
                        <td className="py-3 pr-3 uppercase text-muted-foreground">{log.provider}</td>
                        <td className="py-3 text-right">
                          {ok ? (
                            <span className="inline-flex items-center gap-1 font-medium text-emerald-600 dark:text-emerald-400">
                              <CheckCircle2 className="size-3.5" />
                              已送达
                            </span>
                          ) : (
                            <span
                              className="inline-flex items-center gap-1 font-medium text-rose-500"
                              title={log.errorMessage}
                            >
                              <XCircle className="size-3.5" />
                              失败
                            </span>
                          )}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </div>
  )
}
