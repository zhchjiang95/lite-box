import { Hourglass } from 'lucide-react'
import type { ToolMeta } from '@/registry/types'

export default {
  id: 'countdown-days',
  name: '倒数日与纪念日',
  description:
    '支持多日持续跨度（如高考 3 天、国庆 7 天进行中进度追踪）、公历/农历双历法、按年/月/周循环、百日/千日里程碑、云端同步、多节点邮箱定时提醒与日历 ICS / 海报导出',
  category: 'calendar',
  icon: Hourglass,
  keywords: [
    'countdown',
    'countdown-days',
    'days-matter',
    'anniversary',
    '倒数日',
    '倒计时',
    '纪念日',
    '重要日子',
    '高考倒计时',
    '考研倒计时',
    '持续天数',
    '多日日程',
    '农历生日',
    '邮件提醒',
    '域名续费',
    '发薪日',
    '周年纪念',
    'ics',
  ],
  badge: 'new',
  createdAt: '2026-12-02',
} satisfies ToolMeta
