import { Regex } from 'lucide-react'
import type { ToolMeta } from '@/registry/types'

export default {
  id: 'regex-tester',
  name: '正则表达式测试',
  description:
    '实时匹配高亮与捕获组/命名分组透视、替换与拆分预览、正则语法自动中文解析、多语言代码生成、单元测试批量校验与 18+ 常用正则速查库',
  category: 'dev',
  icon: Regex,
  keywords: [
    'regex',
    'regexp',
    'regex-tester',
    'regex101',
    '正则',
    '正则表达式',
    '正则测试',
    '正则调试',
    '捕获组',
    '分组',
    '正则替换',
    '正则解释',
    '常用正则',
    '匹配高亮',
  ],
  badge: 'new',
  createdAt: '2026-12-03',
} satisfies ToolMeta
