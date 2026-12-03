/** 正则表达式测试器类型、修饰符、语法小抄与常用正则速查库 */

export type RegexFlag = 'g' | 'i' | 'm' | 's' | 'u' | 'd'

export interface FlagMeta {
  flag: RegexFlag
  name: string
  desc: string
}

export const REGEX_FLAGS: FlagMeta[] = [
  { flag: 'g', name: '全局 (global)', desc: '查找全部匹配，而非在首个匹配处停止' },
  { flag: 'i', name: '忽略大小写', desc: '不区分英文字母大小写' },
  { flag: 'm', name: '多行 (multiline)', desc: '^ 和 $ 匹配每一行的行首和行尾' },
  { flag: 's', name: '单行 (dotAll)', desc: '允许点号 . 匹配换行符 \\n' },
  { flag: 'u', name: 'Unicode', desc: '按完整 Unicode 码点匹配，支持 \\p{...} 与 Emoji' },
  { flag: 'd', name: '分组位置 (indices)', desc: '记录每个捕获组的精确起止索引区间' },
]

export interface CaptureGroupItem {
  index: number
  name?: string
  value: string | undefined
  start?: number
  end?: number
}

export interface RegexMatchItem {
  index: number
  match: string
  start: number
  end: number
  groups: CaptureGroupItem[]
}

export interface RegexExecResult {
  valid: boolean
  error: string | null
  durationMs: number
  matches: RegexMatchItem[]
  truncated: boolean
  replacedText: string
  splitParts: string[]
}

export interface ExplainToken {
  raw: string
  category: 'anchor' | 'charset' | 'quantifier' | 'group' | 'escape' | 'operator' | 'literal'
  desc: string
  depth: number
}

export interface RegexUnitCase {
  id: string
  input: string
  expectMatch: boolean
}

export interface RegexPreset {
  id: string
  name: string
  category: '通用校验' | '网络开发' | '日志提取' | '中文专用'
  pattern: string
  flags: RegexFlag[]
  sample: string
  replacement?: string
  cases?: { input: string; expectMatch: boolean }[]
  desc: string
}

export const REGEX_PRESETS: RegexPreset[] = [
  {
    id: 'log-named',
    name: '访问日志解析（命名分组）',
    category: '日志提取',
    pattern:
      '\\[(?<time>\\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2}:\\d{2})\\]\\s+(?<ip>[\\d.]+)\\s+\\|\\s+(?<method>GET|POST|PUT|DELETE)\\s+(?<path>/\\S*)\\s+->\\s+(?<status>\\d{3})\\s+\\((?<ms>\\d+)ms\\)',
    flags: ['g', 'm'],
    sample: `[2026-12-03 10:12:05] 192.168.1.24 | GET /api/auth/status -> 200 (12ms)
[2026-12-03 10:12:18] 112.64.22.8 | POST /api/auth/login -> 401 (38ms)
[2026-12-03 10:13:01] 192.168.1.24 | POST /api/countdowns -> 201 (9ms)`,
    replacement: '$<time> [$<status>] $<method> $<path> ($<ms>ms)',
    desc: '演示命名捕获组 (?<name>...) 精准提取时间、IP、方法、路径与状态码',
  },
  {
    id: 'email',
    name: '电子邮箱 Email',
    category: '通用校验',
    pattern: '(?<user>[a-zA-Z0-9._%+-]+)@(?<domain>[a-zA-Z0-9.-]+\\.[a-zA-Z]{2,})',
    flags: ['g', 'i'],
    sample: `联系我们：noreply@notify.fiume.cn、support_01@example.co.uk
无效示例：abc@、@domain.com、test@localhost`,
    replacement: '***@$<domain>',
    cases: [
      { input: 'noreply@notify.fiume.cn', expectMatch: true },
      { input: 'dev.test+1@gmail.com', expectMatch: true },
      { input: 'invalid-email@', expectMatch: false },
    ],
    desc: '提取并拆分邮箱用户名与域名，支持脱敏替换',
  },
  {
    id: 'cn-mobile',
    name: '中国大陆手机号',
    category: '中文专用',
    pattern: '(?<!\\d)(1[3-9]\\d)(\\d{4})(\\d{4})(?!\\d)',
    flags: ['g'],
    sample: `客服电话：13800138000，备用 19912345678
非手机号：12345678901、138001380009、010-88886666`,
    replacement: '$1****$3',
    cases: [
      { input: '13800138000', expectMatch: true },
      { input: '19912345678', expectMatch: true },
      { input: '12800138000', expectMatch: false },
      { input: '138001380001', expectMatch: false },
    ],
    desc: '支持前后非数字断言，分组 $1/$2/$3 方便一键脱敏为 138****8000',
  },
  {
    id: 'url',
    name: 'HTTP / HTTPS / WSS 网址',
    category: '网络开发',
    pattern: '(?<protocol>https?|wss?)://(?<host>[\\w.-]+)(?::(?<port>\\d{1,5}))?(?<path>/[^\\s"\'<>]*)?',
    flags: ['g', 'i'],
    sample: `主站：https://lb.fiume.cn:3000/tools/api-tester?tab=ws
信令：wss://lb.fiume.cn:3000/ws/lan?channel=transfer
文档：http://example.com/docs`,
    desc: '同时解析 HTTP(S) 与 WS(S) 地址的协议、主机、端口与路径',
  },
  {
    id: 'ipv4',
    name: '精准 IPv4 地址',
    category: '网络开发',
    pattern:
      '\\b(?:(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)\\.){3}(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)\\b',
    flags: ['g'],
    sample: `合法 IP：127.0.0.1、192.168.31.100、255.255.255.0、8.8.8.8
越界 IP：256.1.1.1、192.168.1.999`,
    cases: [
      { input: '192.168.1.1', expectMatch: true },
      { input: '255.255.255.0', expectMatch: true },
      { input: '256.0.0.1', expectMatch: false },
    ],
    desc: '严格校验每段 0~255 范围',
  },
  {
    id: 'cn-idcard',
    name: '18 位居民身份证号',
    category: '中文专用',
    pattern:
      '\\b(?<area>[1-9]\\d{5})(?<birth>(?:19|20)\\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\\d|3[01]))(?<seq>\\d{3})(?<check>[\\dXx])\\b',
    flags: ['g'],
    sample: `示例：11010519990607123X、310101200210018888
错误：110105199913451234`,
    replacement: '$<area>********$<seq>$<check>',
    desc: '校验行政区码、出生年月日与末位 X，并命名分组',
  },
  {
    id: 'date-ymd',
    name: '日期 YYYY-MM-DD',
    category: '通用校验',
    pattern: '\\b(?<year>\\d{4})[-/](?<month>0?[1-9]|1[0-2])[-/](?<day>0?[1-9]|[12]\\d|3[01])\\b',
    flags: ['g'],
    sample: `高考日期：2027-06-07 至 2027-06-09，备份日 2026/12/03
非法日期：2026-13-40`,
    replacement: '$<year>年$<month>月$<day>日',
    desc: '提取年月日并可一键转为中文日期格式',
  },
  {
    id: 'strong-pwd',
    name: '强密码校验（8~20位）',
    category: '通用校验',
    pattern: '^(?=.*[a-z])(?=.*[A-Z])(?=.*\\d)(?=.*[!@#$%^&*._-])[A-Za-z\\d!@#$%^&*._-]{8,20}$',
    flags: ['m'],
    sample: `LiteBox@2026
weakpass
12345678
Abc12345
Admin_999!`,
    cases: [
      { input: 'LiteBox@2026', expectMatch: true },
      { input: 'onlylowercase1!', expectMatch: false },
      { input: 'Short1!', expectMatch: false },
    ],
    desc: '同时包含大写字母、小写字母、数字和特殊符号',
  },
  {
    id: 'chinese',
    name: '提取所有连续中文字符',
    category: '中文专用',
    pattern: '[\\u4e00-\\u9fa5]+',
    flags: ['g'],
    sample: `LiteBox 轻匣工具箱 v1.0 —— 100% 本地浏览器处理，支持 PWA 离线使用！`,
    desc: '匹配基础汉字区间内的连续中文词汇',
  },
  {
    id: 'hex-color',
    name: 'HEX 十六进制色值',
    category: '网络开发',
    pattern: '#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3})\\b',
    flags: ['g'],
    sample: `主题色：#6366f1、#06b6d4、#fff、#10b981cc；非色值：#12345、#gggggg`,
    desc: '兼容 3 位、6 位与带透明度的 8 位 HEX 色值',
  },
  {
    id: 'semver',
    name: '语义化版本号 SemVer',
    category: '网络开发',
    pattern:
      '\\bv?(?<major>0|[1-9]\\d*)\\.(?<minor>0|[1-9]\\d*)\\.(?<patch>0|[1-9]\\d*)(?:-(?<pre>[0-9A-Za-z.-]+))?(?:\\+(?<build>[0-9A-Za-z.-]+))?\\b',
    flags: ['g'],
    sample: `Node v26.1.0, Vite 6.4.6, Release 2.0.0-beta.3+build.42`,
    desc: '提取主版本、次版本、修订号与预发布标签',
  },
  {
    id: 'md-link',
    name: 'Markdown 链接提取',
    category: '日志提取',
    pattern: '\\[(?<text>[^\\]]+)\\]\\((?<url>https?://[^)\\s]+)\\)',
    flags: ['g'],
    sample: `欢迎访问 [轻匣首页](https://lb.fiume.cn:3000) 或查阅 [配置文档](https://example.com/docs/ssl)。`,
    replacement: '<a href="$<url>">$<text></a>',
    desc: '提取 Markdown 链接文案与 URL，可直接替换为 HTML <a> 标签',
  },
  {
    id: 'cn-plate',
    name: '中国车牌号（含新能源）',
    category: '中文专用',
    pattern: '[京津沪渝冀豫云辽黑湘皖鲁新苏浙赣鄂桂甘晋蒙陕吉闽贵粤青藏川宁琼使领][A-Z][A-HJ-NP-Z0-9]{4,5}[A-HJ-NP-Z0-9挂学警港澳]',
    flags: ['g'],
    sample: `油车：京A88888、沪B1234学；新能源绿牌：粤BD12345、苏AF09876`,
    desc: '兼容普通蓝牌、黄牌及 8 位新能源绿牌',
  },
  {
    id: 'thousand-sep',
    name: '数字千分位格式化（替换）',
    category: '通用校验',
    pattern: '\\B(?=(\\d{3})+(?!\\d))',
    flags: ['g'],
    sample: `1234567890
98765.43
1000`,
    replacement: ',',
    desc: '经典零宽先行断言，在替换栏填入逗号即可秒变千分位',
  },
]

export interface CheatItem {
  token: string
  label: string
  group: '字符类' | '量词' | '边界与断言' | '分组与引用'
}

export const REGEX_CHEATSHEET: CheatItem[] = [
  { token: '.', label: '任意非换行字符', group: '字符类' },
  { token: '\\d', label: '数字 [0-9]', group: '字符类' },
  { token: '\\D', label: '非数字', group: '字符类' },
  { token: '\\w', label: '字母/数字/下划线', group: '字符类' },
  { token: '\\s', label: '空白符（空格/Tab/换行）', group: '字符类' },
  { token: '[a-z]', label: '字符区间', group: '字符类' },
  { token: '[^abc]', label: '排除字符集', group: '字符类' },
  { token: '[\\u4e00-\\u9fa5]', label: '中文汉字', group: '字符类' },
  { token: '*', label: '0 次或多次', group: '量词' },
  { token: '+', label: '1 次或多次', group: '量词' },
  { token: '?', label: '0 次或 1 次', group: '量词' },
  { token: '{n,m}', label: 'n 到 m 次', group: '量词' },
  { token: '*?', label: '非贪婪（懒惰）匹配', group: '量词' },
  { token: '^', label: '行首 / 开头', group: '边界与断言' },
  { token: '$', label: '行尾 / 结尾', group: '边界与断言' },
  { token: '\\b', label: '单词边界', group: '边界与断言' },
  { token: '(?=...)', label: '正向先行断言', group: '边界与断言' },
  { token: '(?!...)', label: '负向先行断言', group: '边界与断言' },
  { token: '(?<=...)', label: '正向后行断言', group: '边界与断言' },
  { token: '(...)', label: '编号捕获组', group: '分组与引用' },
  { token: '(?<name>...)', label: '命名捕获组', group: '分组与引用' },
  { token: '(?:...)', label: '非捕获组', group: '分组与引用' },
  { token: '\\1', label: '反向引用第 1 组', group: '分组与引用' },
  { token: 'a|b', label: '或匹配（分支）', group: '分组与引用' },
]
