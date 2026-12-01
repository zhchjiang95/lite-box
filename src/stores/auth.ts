import { create } from 'zustand'

export interface AuthUser {
  id: number
  email: string
  nickname: string
  role: 'admin' | 'user' | string
  emailVerified: boolean
  createdAt: number
  lastLoginAt: number | null
}

export interface MailStatus {
  provider: 'resend' | 'smtp' | 'console' | string
  configured: boolean
  fromEmail: string
  fromName: string
}

export type AuthModalTab = 'login' | 'register' | 'reset' | 'account'
export type EmailCodePurpose = 'register' | 'login' | 'reset'

/** 统一封装认证 JSON 请求（自动携带 HttpOnly Cookie） */
async function authRequest<T>(url: string, options: RequestInit = {}): Promise<T> {
  const res = await fetch(url, {
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
    ...options,
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    throw new Error(data?.message || `请求失败（HTTP ${res.status}）`)
  }
  return data as T
}

export function apiSendCode(email: string, purpose: EmailCodePurpose) {
  return authRequest<{
    ok: boolean
    ttlMinutes: number
    cooldownSec: number
    devConsole?: boolean
    message: string
  }>('/api/auth/send-code', {
    method: 'POST',
    body: JSON.stringify({ email, purpose }),
  })
}

export function apiRegister(payload: {
  email: string
  code: string
  password: string
  nickname?: string
}) {
  return authRequest<{ ok: boolean; user: AuthUser }>('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify(payload),
  })
}

export function apiLogin(payload: { email: string; password?: string; code?: string }) {
  return authRequest<{ ok: boolean; user: AuthUser }>('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify(payload),
  })
}

export function apiResetPassword(payload: { email: string; code: string; newPassword: string }) {
  return authRequest<{ ok: boolean; user: AuthUser; message: string }>('/api/auth/reset-password', {
    method: 'POST',
    body: JSON.stringify(payload),
  })
}

export function apiUpdateProfile(payload: {
  nickname?: string
  currentPassword?: string
  newPassword?: string
}) {
  return authRequest<{ ok: boolean; user: AuthUser }>('/api/auth/profile', {
    method: 'PATCH',
    body: JSON.stringify(payload),
  })
}

export function apiSendTestEmail(to?: string) {
  return authRequest<{
    ok: boolean
    to: string
    provider: string
    messageId: string
    message: string
  }>('/api/auth/test-email', {
    method: 'POST',
    body: JSON.stringify(to ? { to } : {}),
  })
}

interface AuthStoreState {
  initialized: boolean
  loading: boolean
  /** 后端认证服务与 SQLite 均已就绪（纯静态部署时自动为 false，无感知隐藏入口） */
  available: boolean
  allowRegister: boolean
  mail: MailStatus | null
  user: AuthUser | null
  modalOpen: boolean
  modalTab: AuthModalTab
  init: () => Promise<void>
  openModal: (tab?: AuthModalTab) => void
  closeModal: () => void
  setModalTab: (tab: AuthModalTab) => void
  setUser: (user: AuthUser | null) => void
  logout: () => Promise<void>
}

let inflightInit: Promise<void> | null = null

export const useAuth = create<AuthStoreState>((set, get) => ({
  initialized: false,
  loading: false,
  available: false,
  allowRegister: true,
  mail: null,
  user: null,
  modalOpen: false,
  modalTab: 'login',

  init: async () => {
    if (get().initialized) return
    if (inflightInit) return inflightInit
    set({ loading: true })

    inflightInit = (async () => {
      try {
        const res = await fetch('/api/auth/status', { credentials: 'include' })
        if (!res.ok) {
          set({ initialized: true, loading: false, available: false, user: null })
          return
        }
        const data = await res.json()
        const available = Boolean(data?.enabled && data?.ready)
        set({
          initialized: true,
          loading: false,
          available,
          allowRegister: Boolean(data?.allowRegister ?? true),
          mail: data?.mail ?? null,
          user: available && data?.user ? (data.user as AuthUser) : null,
        })
      } catch {
        // 无后端服务（纯静态托管或离线打开）时静默降级
        set({ initialized: true, loading: false, available: false, user: null })
      } finally {
        inflightInit = null
      }
    })()

    return inflightInit
  },

  openModal: (tab) => {
    const user = get().user
    set({
      modalOpen: true,
      modalTab: user ? 'account' : (tab ?? 'login'),
    })
  },

  closeModal: () => set({ modalOpen: false }),

  setModalTab: (tab) => set({ modalTab: tab }),

  setUser: (user) =>
    set((s) => ({
      user,
      modalTab: user ? 'account' : s.modalTab === 'account' ? 'login' : s.modalTab,
    })),

  logout: async () => {
    try {
      await authRequest('/api/auth/logout', { method: 'POST' })
    } catch {
      // 即便网络失败也清理本地用户态
    }
    set({ user: null, modalOpen: false, modalTab: 'login' })
  },
}))
