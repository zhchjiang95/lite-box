import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
} from 'react'
import { toast } from 'sonner'
import {
  ArrowDownAZ,
  ArrowUp,
  ArrowUpAZ,
  Bookmark,
  Check,
  ChevronRight,
  Cloud,
  Download,
  Edit3,
  Eye,
  EyeOff,
  File as FileIcon,
  FileArchive,
  FileAudio,
  FileCode2,
  FileImage,
  FilePlus2,
  FileText,
  FileVideo,
  Folder,
  FolderPlus,
  Globe,
  HardDrive,
  Home,
  Loader2,
  LogIn,
  LogOut,
  Pencil,
  PlugZap,
  RefreshCw,
  Save,
  Search,
  Server,
  ShieldCheck,
  Trash2,
  Upload,
  X,
} from 'lucide-react'
import { ToolShell } from '@/components/tool-kit/ToolShell'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/field'
import { Segmented } from '@/components/ui/segmented'
import { downloadBlob } from '@/lib/file'
import { cn, formatBytes } from '@/lib/utils'
import { useAuth } from '@/stores/auth'
import {
  createWebDavDirectory,
  deleteWebDavEntry,
  fetchWebDavFileBlob,
  getPreviewKind,
  joinRemotePath,
  listWebDavDirectory,
  loadSavedProfiles,
  moveWebDavEntry,
  normalizeRemotePath,
  saveProfiles,
  testWebDavConnection,
  uploadWebDavFile,
  type PreviewKind,
} from './engine'
import {
  WEBDAV_PRESETS,
  type SavedWebDavProfile,
  type SortField,
  type SortOrder,
  type WebDavConnection,
  type WebDavEntry,
  type WebDavTransport,
} from './types'

const MAX_INLINE_TEXT_PREVIEW_BYTES = 2 * 1024 * 1024 // 2 MB 以内支持在线文本查看与编辑

interface PreviewState {
  entry: WebDavEntry
  kind: PreviewKind
  loading: boolean
  blobUrl: string | null
  textContent: string
  originalText: string
  saving: boolean
  error: string | null
}

/** 格式化修改时间 */
function formatModTime(ts: number | null): string {
  if (!ts) return '--'
  const d = new Date(ts)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** 按文件类型渲染图标 */
function EntryIcon({ entry }: { entry: WebDavEntry }) {
  if (entry.isDirectory) {
    return <Folder className="size-4.5 shrink-0 fill-amber-400/25 text-amber-500" />
  }
  const kind = getPreviewKind(entry)
  const ext = entry.name.split('.').pop()?.toLowerCase() || ''
  if (kind === 'image') return <FileImage className="size-4.5 shrink-0 text-emerald-500" />
  if (kind === 'video') return <FileVideo className="size-4.5 shrink-0 text-purple-500" />
  if (kind === 'audio') return <FileAudio className="size-4.5 shrink-0 text-pink-500" />
  if (kind === 'pdf') return <FileText className="size-4.5 shrink-0 text-rose-500" />
  if (kind === 'text') return <FileCode2 className="size-4.5 shrink-0 text-sky-500" />
  if (['zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz'].includes(ext)) {
    return <FileArchive className="size-4.5 shrink-0 text-orange-500" />
  }
  return <FileIcon className="text-muted-foreground size-4.5 shrink-0" />
}

export default function WebDavClientTool() {
  const authAvailable = useAuth((s) => s.available)
  const authUser = useAuth((s) => s.user)
  const openAuthModal = useAuth((s) => s.openModal)
  const isAdmin = authUser?.role === 'admin'
  const canUseProxy = Boolean(!authAvailable || authUser)

  // 连接表单与书签状态
  const [profiles, setProfiles] = useState<SavedWebDavProfile[]>(() => loadSavedProfiles())
  const [draft, setDraft] = useState<WebDavConnection>({
    name: '',
    baseUrl: '',
    username: '',
    password: '',
    transport: 'proxy',
    insecureTls: false,
  })
  const [rememberPassword, setRememberPassword] = useState(false)
  const [showPassword, setShowPassword] = useState(false)
  const [presetHint, setPresetHint] = useState<string>('')
  const [testing, setTesting] = useState(false)
  const [connecting, setConnecting] = useState(false)

  // 已连接网盘浏览状态
  const [activeConn, setActiveConn] = useState<WebDavConnection | null>(null)
  const [currentPath, setCurrentPath] = useState('/')
  const [entries, setEntries] = useState<WebDavEntry[]>([])
  const [loadingList, setLoadingList] = useState(false)
  const [listError, setListError] = useState<string | null>(null)
  const [keyword, setKeyword] = useState('')
  const [sortField, setSortField] = useState<SortField>('name')
  const [sortOrder, setSortOrder] = useState<SortOrder>('asc')

  // 操作弹层与内联交互
  const [creatingFolder, setCreatingFolder] = useState(false)
  const [newFolderName, setNewFolderName] = useState('')
  const [creatingText, setCreatingText] = useState(false)
  const [newTextName, setNewTextName] = useState('note.md')
  const [renamingPath, setRenamingPath] = useState<string | null>(null)
  const [renameValue, setRenameValue] = useState('')
  const [confirmDeletePath, setConfirmDeletePath] = useState<string | null>(null)
  const [busyPath, setBusyPath] = useState<string | null>(null)

  // 上传状态
  const [draggingFiles, setDraggingFiles] = useState(false)
  const [uploadTask, setUploadTask] = useState<{
    fileName: string
    index: number
    total: number
    ratio: number
  } | null>(null)

  // 在线预览 / 文本编辑状态
  const [preview, setPreview] = useState<PreviewState | null>(null)

  const fileInputRef = useRef<HTMLInputElement>(null)
  const previewUrlRef = useRef<string | null>(null)
  const dragDepthRef = useRef(0)

  // 清理预览 Blob URL
  useEffect(() => {
    return () => {
      if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current)
    }
  }, [])

  const closePreview = useCallback(() => {
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current)
      previewUrlRef.current = null
    }
    setPreview(null)
  }, [])

  // 加载目录
  const loadDirectory = useCallback(async (conn: WebDavConnection, dirPath: string) => {
    const norm = normalizeRemotePath(dirPath)
    setLoadingList(true)
    setListError(null)
    setConfirmDeletePath(null)
    setRenamingPath(null)
    try {
      const list = await listWebDavDirectory(conn, norm)
      setCurrentPath(norm)
      setEntries(list)
    } catch (err) {
      const msg = err instanceof Error ? err.message : '读取目录失败'
      setListError(msg)
      toast.error(msg)
    } finally {
      setLoadingList(false)
    }
  }, [])

  // 测试连接
  const handleTest = async () => {
    if (!draft.baseUrl.trim()) {
      toast.warning('请先填写 WebDAV 服务地址')
      return
    }
    if (draft.transport === 'proxy' && authAvailable && !authUser) {
      toast.warning('后端代理模式需要先登录账号')
      openAuthModal('login')
      return
    }
    setTesting(true)
    try {
      const res = await testWebDavConnection(draft)
      if (res.ok) {
        toast.success(`连接成功（HTTP ${res.status}，耗时 ${res.elapsedMs}ms）`)
      } else {
        toast.error(res.message || `连接失败（HTTP ${res.status}）`)
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '连接测试失败')
    } finally {
      setTesting(false)
    }
  }

  // 建立连接并进入根目录
  const handleConnect = async (connOverride?: WebDavConnection) => {
    const target = connOverride ?? draft
    if (!target.baseUrl.trim()) {
      toast.warning('请先填写 WebDAV 服务地址')
      return
    }
    if (target.transport === 'proxy' && authAvailable && !authUser) {
      toast.warning('后端代理模式需要先登录账号')
      openAuthModal('login')
      return
    }
    setConnecting(true)
    try {
      const list = await listWebDavDirectory(target, '/')
      setActiveConn({ ...target })
      setCurrentPath('/')
      setEntries(list)
      setListError(null)
      setKeyword('')
      toast.success(`已连接到 ${target.name || target.baseUrl}`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '连接 WebDAV 失败')
    } finally {
      setConnecting(false)
    }
  }

  // 保存当前配置到书签
  const handleSaveProfile = () => {
    if (!draft.baseUrl.trim()) {
      toast.warning('请先填写 WebDAV 服务地址')
      return
    }
    let defaultName = draft.name.trim()
    if (!defaultName) {
      try {
        defaultName = new URL(draft.baseUrl.trim()).host
      } catch {
        defaultName = draft.baseUrl.trim()
      }
    }
    const now = Date.now()
    setProfiles((prev) => {
      const existing = prev.find(
        (p) => p.baseUrl.trim() === draft.baseUrl.trim() && p.username === draft.username,
      )
      const next: SavedWebDavProfile[] = existing
        ? prev.map((p) =>
            p.id === existing.id
              ? {
                  ...draft,
                  id: existing.id,
                  name: defaultName,
                  rememberPassword,
                  updatedAt: now,
                }
              : p,
          )
        : [
            {
              ...draft,
              id: `${now}-${Math.random().toString(36).slice(2, 6)}`,
              name: defaultName,
              rememberPassword,
              updatedAt: now,
            },
            ...prev,
          ]
      saveProfiles(next)
      return next
    })
    toast.success(
      rememberPassword ? '已保存书签（含本机密码）' : '已保存书签（出于安全未保存密码）',
    )
  }

  const handleDeleteProfile = (id: string) => {
    setProfiles((prev) => {
      const next = prev.filter((p) => p.id !== id)
      saveProfiles(next)
      return next
    })
    toast.info('已删除连接书签')
  }

  const handleDisconnect = () => {
    closePreview()
    setActiveConn(null)
    setEntries([])
    setCurrentPath('/')
    setListError(null)
  }

  // 上传一个或多个文件
  const handleUploadFiles = useCallback(
    async (files: File[]) => {
      if (!activeConn || files.length === 0) return
      let okCount = 0
      for (let i = 0; i < files.length; i++) {
        const file = files[i]
        const destPath = joinRemotePath(currentPath, file.name)
        setUploadTask({ fileName: file.name, index: i + 1, total: files.length, ratio: 0 })
        try {
          await uploadWebDavFile(activeConn, destPath, file, file.type, (ratio) => {
            setUploadTask({ fileName: file.name, index: i + 1, total: files.length, ratio })
          })
          okCount++
        } catch (err) {
          toast.error(`上传 ${file.name} 失败：${err instanceof Error ? err.message : '未知错误'}`)
        }
      }
      setUploadTask(null)
      if (okCount > 0) {
        toast.success(okCount === 1 ? `已上传 ${files[0].name}` : `成功上传 ${okCount} 个文件`)
        void loadDirectory(activeConn, currentPath)
      }
    },
    [activeConn, currentPath, loadDirectory],
  )

  // 新建文件夹
  const handleCreateFolder = async () => {
    if (!activeConn) return
    const trimmed = newFolderName.trim().replace(/[\\/]/g, '')
    if (!trimmed) {
      toast.warning('请输入合法的文件夹名称')
      return
    }
    try {
      await createWebDavDirectory(activeConn, joinRemotePath(currentPath, trimmed))
      toast.success(`已创建文件夹「${trimmed}」`)
      setNewFolderName('')
      setCreatingFolder(false)
      void loadDirectory(activeConn, currentPath)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '创建文件夹失败')
    }
  }

  // 新建空白文本/笔记文件并打开编辑
  const handleCreateTextFile = async () => {
    if (!activeConn) return
    const trimmed = newTextName.trim().replace(/[\\/]/g, '')
    if (!trimmed) {
      toast.warning('请输入文件名')
      return
    }
    const remotePath = joinRemotePath(currentPath, trimmed)
    const initialText = trimmed.endsWith('.md') ? `# ${trimmed.replace(/\.md$/i, '')}\n\n` : ''
    try {
      await uploadWebDavFile(
        activeConn,
        remotePath,
        new Blob([initialText], { type: 'text/plain; charset=utf-8' }),
        'text/plain; charset=utf-8',
      )
      setCreatingText(false)
      setNewTextName('note.md')
      toast.success(`已创建 ${trimmed}`)
      await loadDirectory(activeConn, currentPath)
      // 自动打开编辑器
      setPreview({
        entry: {
          path: remotePath,
          name: trimmed,
          isDirectory: false,
          size: initialText.length,
          contentType: 'text/plain; charset=utf-8',
          lastModified: Date.now(),
          lastModifiedRaw: '',
          etag: '',
        },
        kind: 'text',
        loading: false,
        blobUrl: null,
        textContent: initialText,
        originalText: initialText,
        saving: false,
        error: null,
      })
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '新建文件失败')
    }
  }

  // 重命名
  const handleConfirmRename = async (entry: WebDavEntry) => {
    if (!activeConn) return
    const trimmed = renameValue.trim().replace(/[\\/]/g, '')
    if (!trimmed || trimmed === entry.name) {
      setRenamingPath(null)
      return
    }
    const parent = entry.path.slice(0, entry.path.lastIndexOf('/')) || '/'
    const nextPath = joinRemotePath(parent, trimmed)
    setBusyPath(entry.path)
    try {
      await moveWebDavEntry(activeConn, entry.path, nextPath, entry.isDirectory)
      toast.success(`已重命名为「${trimmed}」`)
      setRenamingPath(null)
      void loadDirectory(activeConn, currentPath)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '重命名失败')
    } finally {
      setBusyPath(null)
    }
  }

  // 删除
  const handleDelete = async (entry: WebDavEntry) => {
    if (!activeConn) return
    setBusyPath(entry.path)
    try {
      await deleteWebDavEntry(activeConn, entry.path, entry.isDirectory)
      toast.success(`已删除「${entry.name}」`)
      setConfirmDeletePath(null)
      void loadDirectory(activeConn, currentPath)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '删除失败')
    } finally {
      setBusyPath(null)
    }
  }

  // 下载
  const handleDownload = async (entry: WebDavEntry) => {
    if (!activeConn || entry.isDirectory) return
    setBusyPath(entry.path)
    try {
      const { blob } = await fetchWebDavFileBlob(activeConn, entry.path)
      downloadBlob(blob, entry.name)
      toast.success(`已开始下载 ${entry.name}`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '下载文件失败')
    } finally {
      setBusyPath(null)
    }
  }

  // 在线预览 / 文本打开编辑
  const handleOpenPreview = async (entry: WebDavEntry) => {
    if (!activeConn || entry.isDirectory) return
    const kind = getPreviewKind(entry)
    if (kind === 'none') {
      void handleDownload(entry)
      return
    }
    if (kind === 'text' && entry.size > MAX_INLINE_TEXT_PREVIEW_BYTES) {
      toast.warning('该文本文件超过 2 MB，请直接下载查看')
      return
    }

    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current)
      previewUrlRef.current = null
    }

    setPreview({
      entry,
      kind,
      loading: true,
      blobUrl: null,
      textContent: '',
      originalText: '',
      saving: false,
      error: null,
    })

    try {
      const { blob } = await fetchWebDavFileBlob(activeConn, entry.path)
      if (kind === 'text') {
        const text = await blob.text()
        setPreview({
          entry,
          kind,
          loading: false,
          blobUrl: null,
          textContent: text,
          originalText: text,
          saving: false,
          error: null,
        })
      } else {
        const url = URL.createObjectURL(blob)
        previewUrlRef.current = url
        setPreview({
          entry,
          kind,
          loading: false,
          blobUrl: url,
          textContent: '',
          originalText: '',
          saving: false,
          error: null,
        })
      }
    } catch (err) {
      setPreview((prev) =>
        prev
          ? {
              ...prev,
              loading: false,
              error: err instanceof Error ? err.message : '加载预览失败',
            }
          : null,
      )
    }
  }

  // 在线文本修改写回 WebDAV
  const handleSaveTextPreview = async () => {
    if (!activeConn || !preview || preview.kind !== 'text') return
    setPreview((prev) => (prev ? { ...prev, saving: true } : null))
    try {
      const blob = new Blob([preview.textContent], { type: 'text/plain; charset=utf-8' })
      await uploadWebDavFile(activeConn, preview.entry.path, blob, 'text/plain; charset=utf-8')
      setPreview((prev) =>
        prev ? { ...prev, saving: false, originalText: prev.textContent } : null,
      )
      toast.success(`已保存修改到 ${preview.entry.name}`)
      void loadDirectory(activeConn, currentPath)
    } catch (err) {
      setPreview((prev) => (prev ? { ...prev, saving: false } : null))
      toast.error(err instanceof Error ? err.message : '保存文件失败')
    }
  }

  // 面包屑分段
  const breadcrumbs = useMemo(() => {
    const parts = currentPath.split('/').filter(Boolean)
    const result: { label: string; path: string }[] = [{ label: '根目录', path: '/' }]
    let acc = ''
    for (const part of parts) {
      acc += `/${part}`
      result.push({ label: part, path: acc })
    }
    return result
  }, [currentPath])

  // 过滤与排序后的目录项（文件夹始终置顶）
  const visibleEntries = useMemo(() => {
    const q = keyword.trim().toLowerCase()
    const filtered = q ? entries.filter((e) => e.name.toLowerCase().includes(q)) : entries
    return [...filtered].sort((a, b) => {
      if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1
      let cmp = 0
      if (sortField === 'name') {
        cmp = a.name.localeCompare(b.name, 'zh-CN', { numeric: true })
      } else if (sortField === 'size') {
        cmp = a.size - b.size
      } else {
        cmp = (a.lastModified ?? 0) - (b.lastModified ?? 0)
      }
      return sortOrder === 'asc' ? cmp : -cmp
    })
  }, [entries, keyword, sortField, sortOrder])

  const folderCount = useMemo(() => entries.filter((e) => e.isDirectory).length, [entries])
  const fileCount = entries.length - folderCount

  // 拖放文件到列表直接上传
  const dropHandlers = {
    onDragEnter: (e: DragEvent) => {
      e.preventDefault()
      dragDepthRef.current++
      if (e.dataTransfer.types.includes('Files')) setDraggingFiles(true)
    },
    onDragOver: (e: DragEvent) => e.preventDefault(),
    onDragLeave: (e: DragEvent) => {
      e.preventDefault()
      dragDepthRef.current--
      if (dragDepthRef.current <= 0) setDraggingFiles(false)
    },
    onDrop: (e: DragEvent) => {
      e.preventDefault()
      dragDepthRef.current = 0
      setDraggingFiles(false)
      const files = Array.from(e.dataTransfer.files || [])
      if (files.length > 0) void handleUploadFiles(files)
    },
  }

  return (
    <ToolShell
      actions={
        activeConn ? (
          <div className="flex flex-wrap items-center gap-2">
            <span className="bg-foreground/[0.06] text-foreground/80 inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium">
              {activeConn.transport === 'proxy' ? (
                <Server className="text-primary size-3.5" />
              ) : (
                <Globe className="size-3.5 text-emerald-500" />
              )}
              <span className="max-w-[180px] truncate">{activeConn.name || activeConn.baseUrl}</span>
            </span>
            <Button variant="outline" size="sm" onClick={handleDisconnect}>
              <LogOut className="size-3.5" />
              切换 / 断开
            </Button>
          </div>
        ) : undefined
      }
    >
      {!activeConn ? (
        /* ==================== 未连接：配置与书签面板 ==================== */
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1.2fr)_minmax(300px,0.8fr)]">
          {/* 左：连接配置表单 */}
          <div className="bg-card space-y-5 rounded-2xl border p-5">
            <div className="space-y-2">
              <div className="text-sm font-semibold">连接模式</div>
              <Segmented<WebDavTransport>
                value={draft.transport}
                onChange={(t) => setDraft((prev) => ({ ...prev, transport: t }))}
                options={[
                  { value: 'proxy', label: '后端代理（推荐 · 免 CORS）', icon: <Server /> },
                  { value: 'direct', label: '浏览器直连', icon: <Globe /> },
                ]}
              />

              {draft.transport === 'proxy' && authAvailable && !authUser && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-700 dark:text-amber-300">
                  <span>后端代理模式需登录后使用，避免公开匿名滥用（也可切换浏览器直连）</span>
                  <Button size="sm" variant="outline" onClick={() => openAuthModal('login')}>
                    <LogIn className="size-3.5" />
                    去登录
                  </Button>
                </div>
              )}

              {draft.transport === 'proxy' && isAdmin && (
                <div className="flex items-center gap-2 rounded-xl border border-emerald-500/25 bg-emerald-500/[0.08] px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300">
                  <ShieldCheck className="size-4 shrink-0" />
                  <span>当前为管理员账号：已解锁代理连接局域网 / 本机 NAS（如 192.168.x.x）</span>
                </div>
              )}
            </div>

            {/* 常用服务快捷模板 */}
            <div className="space-y-2">
              <div className="text-muted-foreground text-xs font-medium">常用 WebDAV 服务模板</div>
              <div className="flex flex-wrap gap-2">
                {WEBDAV_PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => {
                      setDraft((prev) => ({
                        ...prev,
                        name: prev.name || preset.label,
                        baseUrl: preset.baseUrl,
                      }))
                      setPresetHint(preset.hint)
                    }}
                    className="bg-foreground/[0.05] hover:border-primary/40 hover:bg-primary/10 hover:text-primary rounded-lg border border-transparent px-3 py-1.5 text-xs font-medium transition-colors"
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
              {presetHint && (
                <p className="text-muted-foreground text-xs leading-relaxed">{presetHint}</p>
              )}
            </div>

            {/* 表单字段 */}
            <div className="space-y-3.5">
              <div className="space-y-1.5">
                <label className="text-sm font-medium">WebDAV 服务地址</label>
                <input
                  type="url"
                  value={draft.baseUrl}
                  onChange={(e) => setDraft((prev) => ({ ...prev, baseUrl: e.target.value }))}
                  placeholder="https://dav.jianguoyun.com/dav/"
                  className="bg-background focus:border-primary w-full rounded-xl border px-3.5 py-2.5 font-mono text-sm outline-none"
                />
              </div>

              <div className="grid gap-3.5 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <label className="text-sm font-medium">用户名（匿名服务可留空）</label>
                  <input
                    type="text"
                    value={draft.username}
                    onChange={(e) => setDraft((prev) => ({ ...prev, username: e.target.value }))}
                    placeholder="账号 / 邮箱"
                    autoComplete="username"
                    className="bg-background focus:border-primary w-full rounded-xl border px-3.5 py-2.5 text-sm outline-none"
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="text-sm font-medium">密码 / 应用专用密码</label>
                  <div className="relative">
                    <input
                      type={showPassword ? 'text' : 'password'}
                      value={draft.password}
                      onChange={(e) => setDraft((prev) => ({ ...prev, password: e.target.value }))}
                      placeholder="输入密码或授权码"
                      autoComplete="current-password"
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') void handleConnect()
                      }}
                      className="bg-background focus:border-primary w-full rounded-xl border py-2.5 pr-10 pl-3.5 text-sm outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      className="text-muted-foreground hover:text-foreground absolute top-1/2 right-2.5 -translate-y-1/2 p-1"
                      title={showPassword ? '隐藏密码' : '显示密码'}
                    >
                      {showPassword ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                    </button>
                  </div>
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="text-sm font-medium">连接备注名（可选，用于书签）</label>
                <input
                  type="text"
                  value={draft.name}
                  onChange={(e) => setDraft((prev) => ({ ...prev, name: e.target.value }))}
                  placeholder="例如：我的坚果云 / 家里 Alist"
                  className="bg-background focus:border-primary w-full rounded-xl border px-3.5 py-2 text-sm outline-none"
                />
              </div>

              <div className="space-y-2.5 border-t pt-3">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <div className="text-xs font-medium">保存书签时在本机记住密码</div>
                    <div className="text-muted-foreground text-[11px]">
                      仅保存在当前浏览器的 localStorage，公共电脑建议保持关闭
                    </div>
                  </div>
                  <Switch checked={rememberPassword} onChange={setRememberPassword} label="记住密码" />
                </div>

                {draft.transport === 'proxy' && isAdmin && (
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <div className="text-xs font-medium">忽略自签名 HTTPS 证书（仅管理员）</div>
                      <div className="text-muted-foreground text-[11px]">
                        连接内网群晖 / 飞牛等自签名 HTTPS WebDAV 时可开启
                      </div>
                    </div>
                    <Switch
                      checked={Boolean(draft.insecureTls)}
                      onChange={(v) => setDraft((prev) => ({ ...prev, insecureTls: v }))}
                      label="忽略自签名证书"
                    />
                  </div>
                )}
              </div>
            </div>

            {/* 底部主操作 */}
            <div className="flex flex-wrap items-center gap-2.5 pt-1">
              <Button
                className="flex-1"
                disabled={connecting || (draft.transport === 'proxy' && !canUseProxy)}
                onClick={() => void handleConnect()}
              >
                {connecting ? <Loader2 className="size-4 animate-spin" /> : <Cloud className="size-4" />}
                立即连接
              </Button>
              <Button
                variant="outline"
                disabled={testing || (draft.transport === 'proxy' && !canUseProxy)}
                onClick={() => void handleTest()}
              >
                {testing ? <Loader2 className="size-4 animate-spin" /> : <PlugZap className="size-4" />}
                测试连通性
              </Button>
              <Button variant="outline" onClick={handleSaveProfile}>
                <Bookmark className="size-4" />
                保存书签
              </Button>
            </div>
          </div>

          {/* 右：已保存书签 + 使用说明 */}
          <div className="space-y-4">
            <div className="bg-card rounded-2xl border p-5">
              <div className="mb-3 flex items-center justify-between">
                <div className="flex items-center gap-2 text-sm font-semibold">
                  <Bookmark className="text-primary size-4" />
                  已保存的连接（{profiles.length}）
                </div>
                <span className="text-muted-foreground text-xs">仅存本机浏览器</span>
              </div>

              {profiles.length === 0 ? (
                <div className="text-muted-foreground rounded-xl border border-dashed py-8 text-center text-xs">
                  暂无书签，填写左侧配置后点击「保存书签」即可快速切换
                </div>
              ) : (
                <div className="space-y-2">
                  {profiles.map((p) => (
                    <div
                      key={p.id}
                      className="hover:border-primary/40 flex items-center justify-between gap-2 rounded-xl border p-3 transition-colors"
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setDraft({
                            name: p.name,
                            baseUrl: p.baseUrl,
                            username: p.username,
                            password: p.password,
                            transport: p.transport,
                            insecureTls: p.insecureTls,
                          })
                          setRememberPassword(p.rememberPassword)
                          toast.info(`已载入「${p.name}」配置`)
                        }}
                        className="min-w-0 flex-1 text-left"
                      >
                        <div className="flex items-center gap-1.5 text-sm font-medium">
                          <span className="truncate">{p.name}</span>
                          <span className="bg-foreground/[0.06] text-muted-foreground shrink-0 rounded px-1.5 py-0.5 text-[10px]">
                            {p.transport === 'proxy' ? '代理' : '直连'}
                          </span>
                        </div>
                        <div className="text-muted-foreground mt-0.5 truncate font-mono text-[11px]">
                          {p.baseUrl}
                        </div>
                      </button>
                      <div className="flex shrink-0 items-center gap-1">
                        {p.password && (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              setDraft({
                                name: p.name,
                                baseUrl: p.baseUrl,
                                username: p.username,
                                password: p.password,
                                transport: p.transport,
                                insecureTls: p.insecureTls,
                              })
                              void handleConnect(p)
                            }}
                          >
                            连接
                          </Button>
                        )}
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => handleDeleteProfile(p.id)}
                          title="删除书签"
                        >
                          <Trash2 className="size-3.5" />
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="bg-card space-y-2.5 rounded-2xl border p-5 text-xs leading-relaxed">
              <div className="text-foreground flex items-center gap-2 text-sm font-semibold">
                <HardDrive className="text-primary size-4" />
                网页如何连接 WebDAV？
              </div>
              <p className="text-muted-foreground">
                绝大多数 WebDAV 服务（如坚果云、群晖 NAS、Nextcloud）默认不返回浏览器 CORS 跨域头，也不放行{' '}
                <code className="text-foreground">PROPFIND / MKCOL / MOVE</code> 等扩展 HTTP 方法，纯前端直连会被浏览器拦截。
              </p>
              <p className="text-muted-foreground">
                使用本工具默认的<strong className="text-foreground">后端代理模式</strong>
                ，请求经由你的轻匣自建后端流式转发，不落地磁盘、不记录密码，完美解决跨域；若目标服务已配置允许 CORS，也可切至「浏览器直连」。
              </p>
            </div>
          </div>
        </div>
      ) : (
        /* ==================== 已连接：WebDAV 文件浏览器 ==================== */
        <div
          {...dropHandlers}
          className={cn(
            'bg-card relative overflow-hidden rounded-2xl border transition-colors',
            draggingFiles && 'border-primary ring-primary/30 ring-2',
          )}
        >
          {/* 拖放上传遮罩提示 */}
          {draggingFiles && (
            <div className="bg-background/85 pointer-events-none absolute inset-0 z-30 flex flex-col items-center justify-center gap-2 backdrop-blur-sm">
              <Upload className="text-primary size-10 animate-bounce" />
              <div className="text-base font-semibold">松手上传到当前目录</div>
              <div className="text-muted-foreground font-mono text-xs">{currentPath}</div>
            </div>
          )}

          {/* 顶部路径面包屑与工具栏 */}
          <div className="space-y-3 border-b p-4">
            {/* 面包屑导航 */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 flex-wrap items-center gap-1 text-sm">
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={currentPath === '/' || loadingList}
                  onClick={() => {
                    const parent = currentPath.slice(0, currentPath.lastIndexOf('/')) || '/'
                    void loadDirectory(activeConn, parent)
                  }}
                  title="返回上一级"
                >
                  <ArrowUp className="size-4" />
                </Button>
                {breadcrumbs.map((crumb, idx) => {
                  const isLast = idx === breadcrumbs.length - 1
                  return (
                    <div key={crumb.path} className="flex items-center gap-1">
                      {idx > 0 && <ChevronRight className="text-muted-foreground size-3.5" />}
                      <button
                        type="button"
                        disabled={isLast || loadingList}
                        onClick={() => void loadDirectory(activeConn, crumb.path)}
                        className={cn(
                          'inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium transition-colors',
                          isLast
                            ? 'bg-primary/10 text-primary cursor-default'
                            : 'text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground',
                        )}
                      >
                        {idx === 0 && <Home className="size-3.5" />}
                        <span className="max-w-[160px] truncate">{crumb.label}</span>
                      </button>
                    </div>
                  )
                })}
              </div>

              <div className="text-muted-foreground flex items-center gap-2 text-xs tabular-nums">
                <span>
                  {folderCount} 个文件夹 · {fileCount} 个文件
                </span>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={loadingList}
                  onClick={() => void loadDirectory(activeConn, currentPath)}
                  title="刷新当前目录"
                >
                  <RefreshCw className={cn('size-3.5', loadingList && 'animate-spin')} />
                </Button>
              </div>
            </div>

            {/* 操作工具栏 */}
            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  disabled={Boolean(uploadTask)}
                  onClick={() => fileInputRef.current?.click()}
                >
                  <Upload className="size-3.5" />
                  上传文件
                </Button>
                <input
                  ref={fileInputRef}
                  type="file"
                  hidden
                  multiple
                  onChange={(e) => {
                    if (e.target.files?.length) {
                      void handleUploadFiles(Array.from(e.target.files))
                    }
                    e.target.value = ''
                  }}
                />
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setCreatingFolder((v) => !v)
                    setCreatingText(false)
                  }}
                >
                  <FolderPlus className="size-3.5" />
                  新建文件夹
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setCreatingText((v) => !v)
                    setCreatingFolder(false)
                  }}
                >
                  <FilePlus2 className="size-3.5" />
                  新建文本
                </Button>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="relative">
                  <Search className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2" />
                  <input
                    type="text"
                    value={keyword}
                    onChange={(e) => setKeyword(e.target.value)}
                    placeholder="过滤当前目录…"
                    className="bg-background focus:border-primary h-8 w-44 rounded-lg border pr-3 pl-8 text-xs outline-none"
                  />
                </div>
                <select
                  value={sortField}
                  onChange={(e) => setSortField(e.target.value as SortField)}
                  className="bg-background h-8 rounded-lg border px-2 text-xs outline-none"
                >
                  <option value="name">按名称</option>
                  <option value="lastModified">按时间</option>
                  <option value="size">按大小</option>
                </select>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setSortOrder((o) => (o === 'asc' ? 'desc' : 'asc'))}
                  title={sortOrder === 'asc' ? '升序' : '降序'}
                >
                  {sortOrder === 'asc' ? (
                    <ArrowDownAZ className="size-3.5" />
                  ) : (
                    <ArrowUpAZ className="size-3.5" />
                  )}
                </Button>
              </div>
            </div>

            {/* 新建文件夹内联表单 */}
            {creatingFolder && (
              <div className="bg-foreground/[0.03] flex flex-wrap items-center gap-2 rounded-xl border px-3 py-2">
                <FolderPlus className="text-primary size-4 shrink-0" />
                <input
                  type="text"
                  autoFocus
                  value={newFolderName}
                  onChange={(e) => setNewFolderName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void handleCreateFolder()
                    if (e.key === 'Escape') setCreatingFolder(false)
                  }}
                  placeholder="输入新文件夹名称…"
                  className="bg-background focus:border-primary min-w-[200px] flex-1 rounded-lg border px-2.5 py-1 text-xs outline-none"
                />
                <Button size="sm" onClick={() => void handleCreateFolder()}>
                  创建
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setCreatingFolder(false)}>
                  取消
                </Button>
              </div>
            )}

            {/* 新建文本内联表单 */}
            {creatingText && (
              <div className="bg-foreground/[0.03] flex flex-wrap items-center gap-2 rounded-xl border px-3 py-2">
                <FilePlus2 className="text-primary size-4 shrink-0" />
                <input
                  type="text"
                  autoFocus
                  value={newTextName}
                  onChange={(e) => setNewTextName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void handleCreateTextFile()
                    if (e.key === 'Escape') setCreatingText(false)
                  }}
                  placeholder="例如：memo.md 或 config.json"
                  className="bg-background focus:border-primary min-w-[200px] flex-1 rounded-lg border px-2.5 py-1 font-mono text-xs outline-none"
                />
                <Button size="sm" onClick={() => void handleCreateTextFile()}>
                  创建并编辑
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setCreatingText(false)}>
                  取消
                </Button>
              </div>
            )}

            {/* 上传进度条 */}
            {uploadTask && (
              <div className="space-y-1.5 rounded-xl border border-sky-500/30 bg-sky-500/[0.07] px-3.5 py-2.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="flex items-center gap-1.5 font-medium">
                    <Loader2 className="text-primary size-3.5 animate-spin" />
                    正在上传（{uploadTask.index}/{uploadTask.total}）：{uploadTask.fileName}
                  </span>
                  <span className="font-mono font-semibold tabular-nums">
                    {Math.round(uploadTask.ratio * 100)}%
                  </span>
                </div>
                <div className="bg-foreground/10 h-1.5 w-full overflow-hidden rounded-full">
                  <div
                    className="bg-primary h-full rounded-full transition-all duration-150"
                    style={{ width: `${Math.max(4, Math.round(uploadTask.ratio * 100))}%` }}
                  />
                </div>
              </div>
            )}
          </div>

          {/* 文件列表主体 */}
          {loadingList ? (
            <div className="text-muted-foreground flex items-center justify-center gap-2 py-20 text-sm">
              <Loader2 className="size-5 animate-spin" />
              正在加载目录…
            </div>
          ) : listError ? (
            <div className="space-y-3 py-16 text-center">
              <div className="text-sm font-medium text-rose-500">{listError}</div>
              <Button size="sm" variant="outline" onClick={() => void loadDirectory(activeConn, currentPath)}>
                重试
              </Button>
            </div>
          ) : visibleEntries.length === 0 ? (
            <div className="text-muted-foreground space-y-2 py-20 text-center text-sm">
              <div>{keyword ? '当前目录下没有匹配的文件' : '此目录为空，可以直接将本地文件拖到这里上传'}</div>
            </div>
          ) : (
            <div className="divide-y">
              {visibleEntries.map((entry) => {
                const isRenaming = renamingPath === entry.path
                const isConfirmDelete = confirmDeletePath === entry.path
                const isBusy = busyPath === entry.path
                const previewKind = getPreviewKind(entry)

                return (
                  <div
                    key={entry.path}
                    className="hover:bg-foreground/[0.025] flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 transition-colors"
                  >
                    {/* 图标与名称 */}
                    <div className="flex min-w-0 flex-1 items-center gap-3">
                      <EntryIcon entry={entry} />
                      {isRenaming ? (
                        <div className="flex flex-1 items-center gap-1.5">
                          <input
                            type="text"
                            autoFocus
                            value={renameValue}
                            onChange={(e) => setRenameValue(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') void handleConfirmRename(entry)
                              if (e.key === 'Escape') setRenamingPath(null)
                            }}
                            className="bg-background focus:border-primary max-w-xs flex-1 rounded-lg border px-2 py-1 text-sm outline-none"
                          />
                          <Button
                            size="sm"
                            disabled={isBusy}
                            onClick={() => void handleConfirmRename(entry)}
                          >
                            <Check className="size-3.5" />
                          </Button>
                          <Button size="sm" variant="ghost" onClick={() => setRenamingPath(null)}>
                            <X className="size-3.5" />
                          </Button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            if (entry.isDirectory) {
                              void loadDirectory(activeConn, entry.path)
                            } else {
                              void handleOpenPreview(entry)
                            }
                          }}
                          className="hover:text-primary min-w-0 truncate text-left text-sm font-medium transition-colors"
                          title={entry.name}
                        >
                          {entry.name}
                        </button>
                      )}
                    </div>

                    {/* 体积与时间 */}
                    <div className="text-muted-foreground hidden items-center gap-5 font-mono text-xs tabular-nums sm:flex">
                      <span className="w-20 text-right">
                        {entry.isDirectory ? '--' : formatBytes(entry.size)}
                      </span>
                      <span className="w-32 text-right">{formatModTime(entry.lastModified)}</span>
                    </div>

                    {/* 行级操作 */}
                    <div className="flex shrink-0 items-center gap-1">
                      {!entry.isDirectory && previewKind !== 'none' && (
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={isBusy}
                          onClick={() => void handleOpenPreview(entry)}
                          title={previewKind === 'text' ? '查看 / 编辑' : '在线预览'}
                        >
                          {previewKind === 'text' ? (
                            <Edit3 className="size-3.5" />
                          ) : (
                            <Eye className="size-3.5" />
                          )}
                        </Button>
                      )}
                      {!entry.isDirectory && (
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={isBusy}
                          onClick={() => void handleDownload(entry)}
                          title="下载文件"
                        >
                          {isBusy ? (
                            <Loader2 className="size-3.5 animate-spin" />
                          ) : (
                            <Download className="size-3.5" />
                          )}
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={isBusy}
                        onClick={() => {
                          setRenamingPath(entry.path)
                          setRenameValue(entry.name)
                          setConfirmDeletePath(null)
                        }}
                        title="重命名"
                      >
                        <Pencil className="size-3.5" />
                      </Button>

                      {isConfirmDelete ? (
                        <div className="flex items-center gap-1">
                          <Button
                            size="sm"
                            variant="danger"
                            disabled={isBusy}
                            onClick={() => void handleDelete(entry)}
                          >
                            确认删
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => setConfirmDeletePath(null)}
                          >
                            取消
                          </Button>
                        </div>
                      ) : (
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={isBusy}
                          onClick={() => setConfirmDeletePath(entry.path)}
                          title="删除"
                        >
                          <Trash2 className="size-3.5 text-rose-500/80" />
                        </Button>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      )}

      {/* ==================== 在线预览 / 文本编辑弹窗 ==================== */}
      {preview && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"
          onClick={closePreview}
        >
          <div
            className="bg-card-solid flex max-h-[88vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            {/* 头部 */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3">
              <div className="flex min-w-0 items-center gap-2">
                <EntryIcon entry={preview.entry} />
                <span className="truncate text-sm font-semibold">{preview.entry.name}</span>
                {preview.kind === 'text' && preview.textContent !== preview.originalText && (
                  <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[11px] font-medium text-amber-600 dark:text-amber-400">
                    未保存
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2">
                {preview.kind === 'text' && !preview.loading && !preview.error && (
                  <Button
                    size="sm"
                    disabled={preview.saving || preview.textContent === preview.originalText}
                    onClick={() => void handleSaveTextPreview()}
                  >
                    {preview.saving ? (
                      <Loader2 className="size-3.5 animate-spin" />
                    ) : (
                      <Save className="size-3.5" />
                    )}
                    保存回 WebDAV
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => void handleDownload(preview.entry)}
                >
                  <Download className="size-3.5" />
                  下载
                </Button>
                <Button size="sm" variant="ghost" onClick={closePreview}>
                  <X className="size-4" />
                </Button>
              </div>
            </div>

            {/* 内容区 */}
            <div className="flex-1 overflow-auto p-4">
              {preview.loading ? (
                <div className="text-muted-foreground flex items-center justify-center gap-2 py-20 text-sm">
                  <Loader2 className="size-5 animate-spin" />
                  正在加载文件内容…
                </div>
              ) : preview.error ? (
                <div className="py-16 text-center text-sm text-rose-500">{preview.error}</div>
              ) : preview.kind === 'text' ? (
                <textarea
                  value={preview.textContent}
                  onChange={(e) =>
                    setPreview((prev) => (prev ? { ...prev, textContent: e.target.value } : null))
                  }
                  spellCheck={false}
                  className="bg-background focus:border-primary min-h-[55vh] w-full resize-y rounded-xl border p-3.5 font-mono text-xs leading-relaxed outline-none"
                />
              ) : preview.kind === 'image' && preview.blobUrl ? (
                <div className="flex items-center justify-center">
                  <img
                    src={preview.blobUrl}
                    alt={preview.entry.name}
                    className="max-h-[70vh] rounded-lg object-contain"
                  />
                </div>
              ) : preview.kind === 'video' && preview.blobUrl ? (
                <video
                  src={preview.blobUrl}
                  controls
                  playsInline
                  className="mx-auto max-h-[70vh] w-full rounded-lg bg-black"
                />
              ) : preview.kind === 'audio' && preview.blobUrl ? (
                <div className="py-12 text-center">
                  <audio src={preview.blobUrl} controls className="mx-auto w-full max-w-md" />
                </div>
              ) : preview.kind === 'pdf' && preview.blobUrl ? (
                <iframe
                  src={preview.blobUrl}
                  title={preview.entry.name}
                  className="h-[72vh] w-full rounded-lg border"
                />
              ) : null}
            </div>
          </div>
        </div>
      )}
    </ToolShell>
  )
}
