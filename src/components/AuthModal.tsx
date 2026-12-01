import { useEffect, useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router'
import { AnimatePresence, motion } from 'motion/react'
import {
  ArrowRight,
  BellRing,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  LayoutDashboard,
  Loader2,
  LogOut,
  Mail,
  Send,
  Shield,
  Sparkles,
  User,
  X,
} from 'lucide-react'
import { toast } from 'sonner'
import {
  apiLogin,
  apiRegister,
  apiResetPassword,
  apiSendCode,
  apiSendTestEmail,
  apiUpdateProfile,
  useAuth,
  type EmailCodePurpose,
} from '@/stores/auth'
import { cn } from '@/lib/utils'
import { Button } from './ui/button'

const inputCls =
  'border-border bg-card-solid/70 placeholder:text-muted-foreground/70 focus:border-primary/60 focus:ring-primary/20 h-10 w-full rounded-xl border px-3 text-sm outline-none transition-all focus:ring-2'

/** 全局账号登录 / 注册 / 个人中心弹窗 */
export function AuthModal() {
  const navigate = useNavigate()
  const open = useAuth((s) => s.modalOpen)
  const tab = useAuth((s) => s.modalTab)
  const user = useAuth((s) => s.user)
  const allowRegister = useAuth((s) => s.allowRegister)
  const mail = useAuth((s) => s.mail)
  const closeModal = useAuth((s) => s.closeModal)
  const setModalTab = useAuth((s) => s.setModalTab)
  const setUser = useAuth((s) => s.setUser)
  const logout = useAuth((s) => s.logout)

  // 表单通用状态
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [nickname, setNickname] = useState('')
  const [loginByCode, setLoginByCode] = useState(false)
  const [showPwd, setShowPwd] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [sendingCode, setSendingCode] = useState(false)
  const [cooldown, setCooldown] = useState(0)

  // 已登录态：资料修改与管理员测试发信
  const [editNickname, setEditNickname] = useState('')
  const [savingNick, setSavingNick] = useState(false)
  const [pwdPanelOpen, setPwdPanelOpen] = useState(false)
  const [curPassword, setCurPassword] = useState('')
  const [nextPassword, setNextPassword] = useState('')
  const [savingPwd, setSavingPwd] = useState(false)
  const [testEmailTo, setTestEmailTo] = useState('')
  const [sendingTest, setSendingTest] = useState(false)

  // 弹窗打开时锁定滚动 & 监听 ESC
  useEffect(() => {
    if (!open) return
    document.body.style.overflow = 'hidden'
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeModal()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      document.body.style.overflow = ''
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [open, closeModal])

  // 同步当前登录用户信息到编辑框
  useEffect(() => {
    if (user) {
      setEditNickname(user.nickname)
      setTestEmailTo(user.email)
    }
  }, [user])

  // 60s 验证码倒计时
  useEffect(() => {
    if (cooldown <= 0) return
    const timer = window.setInterval(() => {
      setCooldown((c) => (c <= 1 ? 0 : c - 1))
    }, 1000)
    return () => window.clearInterval(timer)
  }, [cooldown])

  const handleSendCode = async (purpose: EmailCodePurpose) => {
    const target = email.trim()
    if (!target || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(target)) {
      toast.error('请先填写正确的邮箱地址')
      return
    }
    setSendingCode(true)
    try {
      const res = await apiSendCode(target, purpose)
      setCooldown(res.cooldownSec || 60)
      toast.success(res.message)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '验证码发送失败')
    } finally {
      setSendingCode(false)
    }
  }

  const handleAuthSubmit = async (e: FormEvent) => {
    e.preventDefault()
    const cleanEmail = email.trim()
    if (!cleanEmail) {
      toast.error('请输入邮箱地址')
      return
    }

    setSubmitting(true)
    try {
      if (tab === 'login') {
        const res = await apiLogin(
          loginByCode
            ? { email: cleanEmail, code: code.trim() }
            : { email: cleanEmail, password },
        )
        setUser(res.user)
        setPassword('')
        setCode('')
        toast.success(`欢迎回来，${res.user.nickname}`)
        closeModal()
      } else if (tab === 'register') {
        const res = await apiRegister({
          email: cleanEmail,
          code: code.trim(),
          password,
          nickname: nickname.trim() || undefined,
        })
        setUser(res.user)
        setPassword('')
        setCode('')
        toast.success(
          res.user.role === 'admin'
            ? `注册成功！${res.user.nickname} 已自动设为站点管理员`
            : `注册成功，欢迎加入轻匣！`,
        )
        closeModal()
      } else if (tab === 'reset') {
        const res = await apiResetPassword({
          email: cleanEmail,
          code: code.trim(),
          newPassword: password,
        })
        setUser(res.user)
        setPassword('')
        setCode('')
        toast.success(res.message || '密码已重置并自动登录')
        closeModal()
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '操作失败，请重试')
    } finally {
      setSubmitting(false)
    }
  }

  const handleSaveNickname = async (e: FormEvent) => {
    e.preventDefault()
    const trimmed = editNickname.trim()
    if (!trimmed || trimmed === user?.nickname) return
    setSavingNick(true)
    try {
      const res = await apiUpdateProfile({ nickname: trimmed })
      setUser(res.user)
      toast.success('昵称已更新')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '更新失败')
    } finally {
      setSavingNick(false)
    }
  }

  const handleChangePassword = async (e: FormEvent) => {
    e.preventDefault()
    if (nextPassword.length < 6) {
      toast.error('新密码至少需要 6 位字符')
      return
    }
    setSavingPwd(true)
    try {
      await apiUpdateProfile({ currentPassword: curPassword, newPassword: nextPassword })
      setCurPassword('')
      setNextPassword('')
      setPwdPanelOpen(false)
      toast.success('密码修改成功，其他设备会话已自动下线')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '密码修改失败')
    } finally {
      setSavingPwd(false)
    }
  }

  const handleSendTestEmail = async () => {
    setSendingTest(true)
    try {
      const res = await apiSendTestEmail(testEmailTo.trim() || undefined)
      toast.success(res.message)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '测试发信失败')
    } finally {
      setSendingTest(false)
    }
  }

  const handleLogout = async () => {
    await logout()
    toast.success('已安全退出登录')
  }

  const codePurpose: EmailCodePurpose =
    tab === 'register' ? 'register' : tab === 'reset' ? 'reset' : 'login'

  return (
    <AnimatePresence>
      {open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          {/* 背景遮罩 */}
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={closeModal}
            className="fixed inset-0 bg-black/50 backdrop-blur-sm"
          />

          {/* 弹窗主体 */}
          <motion.div
            role="dialog"
            aria-modal="true"
            initial={{ opacity: 0, scale: 0.96, y: 12 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 12 }}
            transition={{ type: 'spring', stiffness: 420, damping: 32 }}
            className="glass bg-card-solid/95 relative z-10 max-h-[90dvh] w-full max-w-md overflow-y-auto rounded-2xl border shadow-2xl"
          >
            {/* 顶部标题栏 */}
            <div className="flex items-center justify-between border-b px-5 py-4">
              <div className="flex items-center gap-2.5">
                <span className="from-primary flex size-8 items-center justify-center rounded-xl bg-gradient-to-br to-cyan-500 text-white shadow-sm">
                  {user ? <User className="size-4" /> : <Mail className="size-4" />}
                </span>
                <div>
                  <h2 className="text-base font-semibold">
                    {user
                      ? '账号与邮件通知'
                      : tab === 'register'
                        ? '邮箱注册账号'
                        : tab === 'reset'
                          ? '重置登录密码'
                          : '登录轻匣账号'}
                  </h2>
                  <p className="text-muted-foreground text-xs">
                    {user ? '已接入 SQLite 持久化与邮件通知底层' : '用于云端提醒、倒数日与预警邮件通知'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={closeModal}
                aria-label="关闭弹窗"
                className="text-muted-foreground hover:text-foreground hover:bg-foreground/[0.06] flex size-8 items-center justify-center rounded-lg transition-colors"
              >
                <X className="size-4" />
              </button>
            </div>

            <div className="p-5">
              {/* ============ 已登录：账号管理与测试发信面板 ============ */}
              {user ? (
                <div className="space-y-4">
                  {/* 用户信息卡片 */}
                  <div className="bg-foreground/[0.03] flex items-center gap-3.5 rounded-2xl border p-4">
                    <div className="from-primary flex size-12 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br to-cyan-500 text-lg font-bold text-white shadow-sm">
                      {user.nickname.slice(0, 1).toUpperCase()}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="truncate font-semibold">{user.nickname}</span>
                        {user.role === 'admin' && (
                          <span className="bg-primary/15 text-primary inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium">
                            <Shield className="size-3" />
                            管理员
                          </span>
                        )}
                      </div>
                      <div className="text-muted-foreground mt-0.5 flex items-center gap-1.5 truncate text-xs">
                        <span className="truncate">{user.email}</span>
                        {user.emailVerified && (
                          <CheckCircle2 className="size-3.5 shrink-0 text-emerald-500" />
                        )}
                      </div>
                    </div>
                  </div>

                  {/* 后续功能预告提示 */}
                  <div className="flex items-start gap-2.5 rounded-xl bg-indigo-500/10 p-3 text-xs text-indigo-700 dark:text-indigo-300">
                    <BellRing className="mt-0.5 size-4 shrink-0" />
                    <span className="leading-relaxed">
                      你的邮箱已验证绑定。后续上线「倒数日提醒」「平台预警消息」等功能时，系统将默认向此邮箱发送通知。
                    </span>
                  </div>

                  {/* 修改昵称 */}
                  <form onSubmit={handleSaveNickname} className="space-y-1.5">
                    <label className="text-muted-foreground text-xs font-medium">显示昵称</label>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={editNickname}
                        onChange={(e) => setEditNickname(e.target.value)}
                        maxLength={32}
                        className={inputCls}
                        placeholder="输入昵称"
                      />
                      <Button
                        type="submit"
                        variant="secondary"
                        disabled={savingNick || !editNickname.trim() || editNickname.trim() === user.nickname}
                      >
                        {savingNick ? <Loader2 className="animate-spin" /> : '保存'}
                      </Button>
                    </div>
                  </form>

                  {/* 折叠修改密码 */}
                  <div className="rounded-xl border">
                    <button
                      type="button"
                      onClick={() => setPwdPanelOpen((v) => !v)}
                      className="flex w-full items-center justify-between px-3.5 py-2.5 text-sm font-medium"
                    >
                      <span className="flex items-center gap-2">
                        <KeyRound className="text-muted-foreground size-4" />
                        修改登录密码
                      </span>
                      <span className="text-muted-foreground text-xs">
                        {pwdPanelOpen ? '收起' : '展开'}
                      </span>
                    </button>
                    {pwdPanelOpen && (
                      <form onSubmit={handleChangePassword} className="space-y-2.5 border-t p-3.5">
                        <input
                          type="password"
                          value={curPassword}
                          onChange={(e) => setCurPassword(e.target.value)}
                          className={inputCls}
                          placeholder="当前密码"
                          required
                        />
                        <input
                          type="password"
                          value={nextPassword}
                          onChange={(e) => setNextPassword(e.target.value)}
                          className={inputCls}
                          placeholder="新密码（至少 6 位）"
                          minLength={6}
                          required
                        />
                        <Button type="submit" variant="primary" size="sm" disabled={savingPwd} className="w-full">
                          {savingPwd && <Loader2 className="animate-spin" />}
                          确认修改密码
                        </Button>
                      </form>
                    )}
                  </div>

                  {/* 管理员专属：管理后台直达入口 + 测试发信通道 */}
                  {user.role === 'admin' && (
                    <div className="space-y-2.5 rounded-xl border border-dashed p-3.5">
                      <button
                        type="button"
                        onClick={() => {
                          closeModal()
                          navigate('/admin', { viewTransition: true })
                        }}
                        className="bg-primary/10 text-primary hover:bg-primary/15 flex w-full items-center justify-between rounded-xl px-3 py-2.5 text-xs font-semibold transition-colors"
                      >
                        <span className="flex items-center gap-2">
                          <LayoutDashboard className="size-4" />
                          打开管理后台（用户 · 访问日志 · 平台预警 · 通知开关）
                        </span>
                        <ArrowRight className="size-3.5" />
                      </button>

                      <div className="flex items-center justify-between pt-1">
                        <span className="flex items-center gap-1.5 text-xs font-semibold">
                          <Sparkles className="text-primary size-3.5" />
                          发信通道自检
                        </span>
                        <span
                          className={cn(
                            'rounded-full px-2 py-0.5 text-[11px] font-medium',
                            mail?.configured
                              ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                              : 'bg-amber-500/15 text-amber-600 dark:text-amber-400',
                          )}
                        >
                          {(mail?.provider || 'console').toUpperCase()}
                          {mail?.configured ? ' 已就绪' : ' 待配置'}
                        </span>
                      </div>
                      {mail?.fromEmail && (
                        <p className="text-muted-foreground truncate text-xs">
                          发件人：{mail.fromName} &lt;{mail.fromEmail}&gt;
                        </p>
                      )}
                      <div className="flex gap-2">
                        <input
                          type="email"
                          value={testEmailTo}
                          onChange={(e) => setTestEmailTo(e.target.value)}
                          className={inputCls}
                          placeholder="测试收件邮箱"
                        />
                        <Button
                          type="button"
                          variant="outline"
                          disabled={sendingTest || !mail?.configured}
                          onClick={handleSendTestEmail}
                        >
                          {sendingTest ? <Loader2 className="animate-spin" /> : <Send />}
                          测试发信
                        </Button>
                      </div>
                    </div>
                  )}

                  {/* 退出登录 */}
                  <Button type="button" variant="danger" onClick={handleLogout} className="w-full">
                    <LogOut />
                    退出登录
                  </Button>
                </div>
              ) : (
                /* ============ 未登录：登录 / 注册 / 重置密码 ============ */
                <div className="space-y-4">
                  {/* 顶部 Tab 切换 */}
                  {tab !== 'reset' && (
                    <div className="bg-foreground/[0.05] grid grid-cols-2 gap-1 rounded-xl p-1">
                      <button
                        type="button"
                        onClick={() => setModalTab('login')}
                        className={cn(
                          'h-9 rounded-lg text-sm font-medium transition-all',
                          tab === 'login'
                            ? 'bg-card-solid text-foreground shadow-sm'
                            : 'text-muted-foreground hover:text-foreground',
                        )}
                      >
                        登录
                      </button>
                      <button
                        type="button"
                        disabled={!allowRegister}
                        onClick={() => setModalTab('register')}
                        className={cn(
                          'h-9 rounded-lg text-sm font-medium transition-all disabled:opacity-45',
                          tab === 'register'
                            ? 'bg-card-solid text-foreground shadow-sm'
                            : 'text-muted-foreground hover:text-foreground',
                        )}
                      >
                        {allowRegister ? '邮箱注册' : '注册已关闭'}
                      </button>
                    </div>
                  )}

                  {/* 发信模式提示 */}
                  {mail?.provider === 'console' && (
                    <div className="rounded-xl bg-amber-500/10 px-3 py-2 text-xs leading-relaxed text-amber-700 dark:text-amber-300">
                      当前后端为本地 <strong>Console 调试模式</strong>，点击发送后验证码会打印在服务端终端窗口。
                    </div>
                  )}
                  {mail && !mail.configured && (
                    <div className="rounded-xl bg-red-500/10 px-3 py-2 text-xs leading-relaxed text-red-600 dark:text-red-400">
                      邮件通道尚未完善配置，请先在 <code>server/config.json</code> 中填写 Resend API Key 或 SMTP 授权码。
                    </div>
                  )}

                  <form onSubmit={handleAuthSubmit} className="space-y-3.5">
                    {/* 邮箱 */}
                    <div className="space-y-1.5">
                      <label className="text-muted-foreground text-xs font-medium">邮箱地址</label>
                      <input
                        type="email"
                        autoComplete="email"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        className={inputCls}
                        placeholder="name@example.com"
                        required
                      />
                    </div>

                    {/* 验证码（注册 / 重置密码 / 验证码登录时展示） */}
                    {(tab === 'register' || tab === 'reset' || (tab === 'login' && loginByCode)) && (
                      <div className="space-y-1.5">
                        <label className="text-muted-foreground text-xs font-medium">邮箱 6 位验证码</label>
                        <div className="flex gap-2">
                          <input
                            type="text"
                            inputMode="numeric"
                            maxLength={6}
                            value={code}
                            onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                            className={cn(inputCls, 'tracking-[0.25em] tabular-nums')}
                            placeholder="6 位数字"
                            required
                          />
                          <Button
                            type="button"
                            variant="outline"
                            disabled={sendingCode || cooldown > 0}
                            onClick={() => handleSendCode(codePurpose)}
                            className="min-w-[104px]"
                          >
                            {sendingCode ? (
                              <Loader2 className="animate-spin" />
                            ) : cooldown > 0 ? (
                              `${cooldown}s 后重试`
                            ) : (
                              '获取验证码'
                            )}
                          </Button>
                        </div>
                      </div>
                    )}

                    {/* 密码（密码登录 / 注册 / 重置密码时展示） */}
                    {(tab === 'register' || tab === 'reset' || (tab === 'login' && !loginByCode)) && (
                      <div className="space-y-1.5">
                        <label className="text-muted-foreground text-xs font-medium">
                          {tab === 'reset' ? '设置新密码' : tab === 'register' ? '设置密码（至少 6 位）' : '登录密码'}
                        </label>
                        <div className="relative">
                          <input
                            type={showPwd ? 'text' : 'password'}
                            autoComplete={tab === 'login' ? 'current-password' : 'new-password'}
                            value={password}
                            onChange={(e) => setPassword(e.target.value)}
                            className={cn(inputCls, 'pr-10')}
                            placeholder={tab === 'login' ? '请输入密码' : '至少 6 位字符'}
                            minLength={6}
                            required
                          />
                          <button
                            type="button"
                            onClick={() => setShowPwd((v) => !v)}
                            className="text-muted-foreground hover:text-foreground absolute top-1/2 right-2.5 -translate-y-1/2 p-1"
                            aria-label={showPwd ? '隐藏密码' : '显示密码'}
                          >
                            {showPwd ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                          </button>
                        </div>
                      </div>
                    )}

                    {/* 注册可选昵称 */}
                    {tab === 'register' && (
                      <div className="space-y-1.5">
                        <label className="text-muted-foreground text-xs font-medium">昵称（选填）</label>
                        <input
                          type="text"
                          value={nickname}
                          onChange={(e) => setNickname(e.target.value)}
                          maxLength={32}
                          className={inputCls}
                          placeholder="留空则默认使用邮箱前缀"
                        />
                      </div>
                    )}

                    {/* 登录页辅助切换 */}
                    {tab === 'login' && (
                      <div className="flex items-center justify-between text-xs">
                        <button
                          type="button"
                          onClick={() => {
                            setLoginByCode((v) => !v)
                            setCode('')
                          }}
                          className="text-primary hover:underline"
                        >
                          {loginByCode ? '改用密码登录' : '改用邮箱验证码登录'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setModalTab('reset')}
                          className="text-muted-foreground hover:text-foreground hover:underline"
                        >
                          忘记密码？
                        </button>
                      </div>
                    )}

                    {tab === 'reset' && (
                      <div className="text-xs">
                        <button
                          type="button"
                          onClick={() => setModalTab('login')}
                          className="text-primary hover:underline"
                        >
                          ← 返回账号登录
                        </button>
                      </div>
                    )}

                    <Button type="submit" variant="primary" size="md" disabled={submitting} className="w-full">
                      {submitting && <Loader2 className="animate-spin" />}
                      {tab === 'register'
                        ? '验证并完成注册'
                        : tab === 'reset'
                          ? '重置密码并登录'
                          : '立即登录'}
                    </Button>
                  </form>
                </div>
              )}
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  )
}
