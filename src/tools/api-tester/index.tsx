import { useState } from 'react'
import { History, Pin, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Segmented } from '@/components/ui/segmented'
import { cn } from '@/lib/utils'
import { useAuth } from '@/stores/auth'
import { HttpPanel } from './HttpPanel'
import { WsPanel } from './WsPanel'
import {
  createDefaultHttpDraft,
  getOriginDefaults,
  loadHistory,
  pushHistory,
  saveHistory,
} from './engine'
import {
  METHOD_COLOR_CLS,
  type HttpRequestDraft,
  type ProtocolTab,
  type SavedHistoryEntry,
} from './types'

/** API 与 WS/WSS 接口测试主工作台 */
export default function ApiTesterTool() {
  const authAvailable = useAuth((s) => s.available)
  const authUser = useAuth((s) => s.user)
  const openAuthModal = useAuth((s) => s.openModal)

  const canUseBackendAssist = Boolean(authAvailable && authUser)

  const [tab, setTab] = useState<ProtocolTab>('ws')
  const [httpDraft, setHttpDraft] = useState<HttpRequestDraft>(() => createDefaultHttpDraft())
  const [wsUrl, setWsUrl] = useState(() => `${getOriginDefaults().wsOrigin}/ws/lan?channel=transfer`)
  const [wsProtocols, setWsProtocols] = useState('')
  const [history, setHistory] = useState<SavedHistoryEntry[]>(() => loadHistory())
  const [showHistory, setShowHistory] = useState(false)

  const handleHttpSent = (draft: HttpRequestDraft) => {
    const next = pushHistory({
      protocol: 'http',
      name: draft.url,
      method: draft.method,
      url: draft.url,
      httpDraft: draft,
    })
    setHistory(next)
  }

  const handleWsConnected = (url: string, protocols: string) => {
    const next = pushHistory({
      protocol: 'ws',
      name: url,
      url,
      wsProtocols: protocols,
    })
    setHistory(next)
  }

  const handleReplay = (item: SavedHistoryEntry) => {
    if (item.protocol === 'http' && item.httpDraft) {
      setHttpDraft(item.httpDraft)
      setTab('http')
    } else if (item.protocol === 'ws') {
      setWsUrl(item.url)
      setWsProtocols(item.wsProtocols || '')
      setTab('ws')
    }
    toast.success('已载入接口配置')
  }

  const handleTogglePin = (id: string) => {
    const next = history.map((h) => (h.id === id ? { ...h, pinned: !h.pinned } : h))
    next.sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || b.createdAt - a.createdAt)
    saveHistory(next)
    setHistory(next)
  }

  const handleRemoveHistory = (id: string) => {
    const next = history.filter((h) => h.id !== id)
    saveHistory(next)
    setHistory(next)
  }

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 pb-12">
      {/* 顶部协议切换与历史开关 */}
      <section className="glass flex flex-wrap items-center justify-between gap-3 rounded-2xl border px-4 py-3">
        <div className="flex flex-wrap items-center gap-3">
          <Segmented
            value={tab}
            onChange={(v) => setTab(v as ProtocolTab)}
            options={[
              { value: 'ws', label: 'WebSocket (WS / WSS)' },
              { value: 'http', label: 'HTTP / HTTPS 接口' },
            ]}
          />
          <span className="text-muted-foreground hidden text-xs md:inline">
            {tab === 'ws'
              ? '支持浏览器实时长连接测试、自动心跳与服务端 TLS 证书 / 101 响应头深度探测'
              : '支持 Query/Headers/Auth/Body 调试、cURL 生成与登录后的后端跨域代理'}
          </span>
        </div>

        <Button
          variant={showHistory ? 'secondary' : 'outline'}
          size="sm"
          onClick={() => setShowHistory((v) => !v)}
          className="h-8 text-xs"
        >
          <History className="size-3.5" />
          历史与收藏 ({history.length})
        </Button>
      </section>

      {/* 可折叠历史与收藏抽屉 */}
      {showHistory && (
        <section className="glass space-y-2.5 rounded-2xl border p-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold">最近调试记录与收藏（本地持久化）</span>
            {history.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  const kept = history.filter((h) => h.pinned)
                  saveHistory(kept)
                  setHistory(kept)
                  toast.success('已清理未收藏的历史记录')
                }}
                className="text-muted-foreground hover:text-rose-500 text-xs"
              >
                清理未收藏记录
              </button>
            )}
          </div>
          {history.length === 0 ? (
            <div className="text-muted-foreground py-6 text-center text-xs">暂无测试历史</div>
          ) : (
            <div className="grid max-h-60 grid-cols-1 gap-2 overflow-y-auto md:grid-cols-2">
              {history.map((item) => (
                <div
                  key={item.id}
                  onClick={() => handleReplay(item)}
                  className="bg-foreground/[0.025] hover:border-primary/50 flex cursor-pointer items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs transition-colors"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <span
                      className={cn(
                        'shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px] font-bold',
                        item.protocol === 'ws'
                          ? 'bg-indigo-500/15 text-indigo-600 dark:text-indigo-400'
                          : item.method
                            ? METHOD_COLOR_CLS[item.method]
                            : 'bg-muted',
                      )}
                    >
                      {item.protocol === 'ws' ? 'WS' : item.method}
                    </span>
                    <span className="truncate font-mono text-[11px]">{item.url}</span>
                  </div>
                  <div
                    className="flex shrink-0 items-center gap-1"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      onClick={() => handleTogglePin(item.id)}
                      className={cn(
                        'flex size-6 items-center justify-center rounded-md hover:bg-foreground/[0.06]',
                        item.pinned ? 'text-primary' : 'text-muted-foreground',
                      )}
                      title={item.pinned ? '取消收藏' : '收藏置顶'}
                    >
                      <Pin className="size-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleRemoveHistory(item.id)}
                      className="text-muted-foreground hover:text-rose-500 flex size-6 items-center justify-center rounded-md hover:bg-rose-500/10"
                      title="删除"
                    >
                      <Trash2 className="size-3" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* 协议主面板 */}
      {tab === 'ws' ? (
        <WsPanel
          url={wsUrl}
          protocolsText={wsProtocols}
          onUrlChange={setWsUrl}
          onProtocolsChange={setWsProtocols}
          canUseServerProbe={canUseBackendAssist}
          onRequestLogin={() => openAuthModal('login')}
          onConnectedRecord={handleWsConnected}
        />
      ) : (
        <HttpPanel
          draft={httpDraft}
          onChange={setHttpDraft}
          canUseProxy={canUseBackendAssist}
          onRequestLogin={() => openAuthModal('login')}
          onRequestSent={handleHttpSent}
        />
      )}
    </div>
  )
}
