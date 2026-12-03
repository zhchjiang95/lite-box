/** 局域网临时聊天室类型与常量定义 */

export type DeviceType = 'phone' | 'tablet' | 'desktop'
export type ConnectionState = 'connecting' | 'connected' | 'disconnected'
export type ChatMessageKind = 'text' | 'code' | 'image' | 'system'

export interface PeerInfo {
  id: string
  name: string
  deviceType: DeviceType
  osLabel: string
  browserLabel: string
  color: string
}

export interface ChatReplyRef {
  id: string
  fromName: string
  preview: string
}

export interface ChatMessage {
  id: string
  kind: ChatMessageKind
  text: string
  language?: string
  imageDataUrl?: string
  imageWidth?: number
  imageHeight?: number
  replyTo?: ChatReplyRef
  /** emoji -> 点赞成员 peerId 列表 */
  reactions?: Record<string, string[]>
  fromId: string
  fromName: string
  fromColor: string
  deviceType: DeviceType
  timestamp: number
}

export const QUICK_REACTIONS = ['👍', '❤️', '😂', '🎉', '🔥', '👀']

export const CODE_LANGUAGES = [
  { id: 'javascript', label: 'JavaScript' },
  { id: 'typescript', label: 'TypeScript' },
  { id: 'python', label: 'Python' },
  { id: 'json', label: 'JSON' },
  { id: 'bash', label: 'Shell / Bash' },
  { id: 'sql', label: 'SQL' },
  { id: 'html', label: 'HTML / XML' },
  { id: 'css', label: 'CSS' },
  { id: 'go', label: 'Go' },
  { id: 'java', label: 'Java' },
  { id: 'yaml', label: 'YAML' },
  { id: 'plaintext', label: '纯文本' },
]
