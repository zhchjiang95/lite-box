import { useMemo, useRef, useState } from 'react'
import {
  AlertCircle,
  BookOpen,
  Check,
  CheckCircle2,
  Code2,
  Copy,
  Download,
  FlaskConical,
  Layers,
  ListChecks,
  Plus,
  Replace,
  Search,
  Sparkles,
  Trash2,
  XCircle,
} from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Segmented } from '@/components/ui/segmented'
import { Tooltip } from '@/components/ui/tooltip'
import { downloadBlob } from '@/lib/file'
import { cn } from '@/lib/utils'
import {
  buildCodeSnippet,
  buildHighlightSegments,
  explainRegexPattern,
  runRegexTest,
} from './engine'
import {
  REGEX_CHEATSHEET,
  REGEX_FLAGS,
  REGEX_PRESETS,
  type ExplainToken,
  type RegexFlag,
  type RegexPreset,
  type RegexUnitCase,
} from './types'

type RightTab = 'matches' | 'replace' | 'explain' | 'tests'
type CodeLang = 'js' | 'python' | 'go' | 'java'

const DEFAULT_PRESET = REGEX_PRESETS[0]

const TOKEN_BADGE_CLS: Record<ExplainToken['category'], string> = {
  anchor: 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
  charset: 'bg-sky-500/15 text-sky-700 dark:text-sky-300',
  quantifier: 'bg-violet-500/15 text-violet-700 dark:text-violet-300',
  group: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
  escape: 'bg-rose-500/15 text-rose-700 dark:text-rose-300',
  operator: 'bg-orange-500/15 text-orange-700 dark:text-orange-300',
  literal: 'bg-foreground/[0.07] text-foreground',
}

/** 正则表达式测试与可视化分析工作台 */
export default function RegexTesterTool() {
  const [pattern, setPattern] = useState(DEFAULT_PRESET.pattern)
  const [flags, setFlags] = useState<RegexFlag[]>(DEFAULT_PRESET.flags)
  const [text, setText] = useState(DEFAULT_PRESET.sample)
  const [replacement, setReplacement] = useState(DEFAULT_PRESET.replacement || '')

  const [rightTab, setRightTab] = useState<RightTab>('matches')
  const [activeMatchIndex, setActiveMatchIndex] = useState<number | null>(null)
  const [showPresets, setShowPresets] = useState(false)
  const [showCheat, setShowCheat] = useState(false)
  const [showCode, setShowCode] = useState(false)
  const [codeLang, setCodeLang] = useState<CodeLang>('js')
  const [presetCat, setPresetCat] = useState<string>('全部')
  const [presetQuery, setPresetQuery] = useState('')
  const [copiedKey, setCopiedKey] = useState<string | null>(null)

  // 单元测试断言列表
  const [unitCases, setUnitCases] = useState<RegexUnitCase[]>([
    { id: 'c1', input: '[2026-12-03 10:12:05] 192.168.1.24 | GET /api/auth/status -> 200 (12ms)', expectMatch: true },
    { id: 'c2', input: 'invalid log line without timestamp', expectMatch: false },
  ])
  const [newCaseInput, setNewCaseInput] = useState('')
  const [newCaseExpect, setNewCaseExpect] = useState(true)

  const patternInputRef = useRef<HTMLInputElement | null>(null)

  // 执行实时匹配与替换
  const execResult = useMemo(
    () => runRegexTest(pattern, flags, text, replacement),
    [pattern, flags, text, replacement],
  )

  // 构建高亮片段
  const highlightSegments = useMemo(
    () => buildHighlightSegments(text, execResult.matches),
    [text, execResult.matches],
  )

  // 语法中文解释
  const explainTokens = useMemo(
    () => (pattern ? explainRegexPattern(pattern) : []),
    [pattern],
  )

  // 单元测试批量评估
  const unitResults = useMemo(() => {
    const flagStr = flags.filter((f) => f !== 'g').join('')
    let testRe: RegExp | null = null
    if (pattern && execResult.valid) {
      try {
        testRe = new RegExp(pattern, flagStr)
      } catch {
        testRe = null
      }
    }
    return unitCases.map((c) => {
      const actual = testRe ? testRe.test(c.input) : false
      const passed = Boolean(testRe) && actual === c.expectMatch
      return { ...c, actual, passed }
    })
  }, [unitCases, pattern, flags, execResult.valid])

  const unitPassedCount = unitResults.filter((r) => r.passed).length

  const toggleFlag = (f: RegexFlag) => {
    setFlags((prev) => (prev.includes(f) ? prev.filter((x) => x !== f) : [...prev, f]))
  }

  const copyText = async (key: string, value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value)
      setCopiedKey(key)
      toast.success(`已复制${label}`)
      window.setTimeout(() => setCopiedKey((k) => (k === key ? null : k)), 1500)
    } catch {
      toast.error('复制失败')
    }
  }

  /** 在正则输入框光标处插入语法 Token */
  const insertToken = (token: string) => {
    const el = patternInputRef.current
    if (!el) {
      setPattern((p) => p + token)
      return
    }
    const start = el.selectionStart ?? pattern.length
    const end = el.selectionEnd ?? pattern.length
    const next = pattern.slice(0, start) + token + pattern.slice(end)
    setPattern(next)
    window.requestAnimationFrame(() => {
      el.focus()
      const pos = start + token.length
      el.setSelectionRange(pos, pos)
    })
  }

  /** 应用速查库模板 */
  const applyPreset = (p: RegexPreset) => {
    setPattern(p.pattern)
    setFlags(p.flags)
    setText(p.sample)
    setReplacement(p.replacement ?? '')
    setActiveMatchIndex(null)
    if (p.cases && p.cases.length > 0) {
      setUnitCases(
        p.cases.map((c, idx) => ({
          id: `${p.id}-${idx}`,
          input: c.input,
          expectMatch: c.expectMatch,
        })),
      )
    }
    setShowPresets(false)
    toast.success(`已载入「${p.name}」`)
  }

  const filteredPresets = useMemo(() => {
    const q = presetQuery.trim().toLowerCase()
    return REGEX_PRESETS.filter((p) => {
      if (presetCat !== '全部' && p.category !== presetCat) return false
      if (q && !`${p.name} ${p.desc} ${p.pattern}`.toLowerCase().includes(q)) return false
      return true
    })
  }, [presetCat, presetQuery])

  const flagStr = flags.join('')
  const literalStr = `/${pattern.replace(/(?<!\\)\//g, '\\/')}/${flagStr}`

  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-4 pb-12">
      {/* ==================== 顶部正则输入与修饰符栏 ==================== */}
      <section className="glass space-y-3 rounded-2xl border p-4">
        <div className="flex flex-col gap-2.5 lg:flex-row lg:items-center">
          {/* /pattern/flags 一体化输入条 */}
          <div
            className={cn(
              'bg-card-solid/85 flex h-11 flex-1 items-center gap-1 rounded-xl border px-3 font-mono text-sm transition-all focus-within:ring-2',
              execResult.valid
                ? 'border-border focus-within:border-primary/60 focus-within:ring-primary/20'
                : 'border-rose-500/70 focus-within:ring-rose-500/20',
            )}
          >
            <span className="text-muted-foreground select-none text-base font-bold">/</span>
            <input
              ref={patternInputRef}
              type="text"
              value={pattern}
              onChange={(e) => {
                setPattern(e.target.value)
                setActiveMatchIndex(null)
              }}
              placeholder="输入正则表达式，例如 (?<year>\\d{4})-(\\d{2})-(\\d{2})"
              spellCheck={false}
              className="min-w-0 flex-1 bg-transparent outline-none"
            />
            <span className="text-muted-foreground select-none text-base font-bold">/</span>
            <span className="text-primary shrink-0 font-bold">{flagStr}</span>
          </div>

          {/* 快捷按钮组 */}
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              variant={showPresets ? 'primary' : 'outline'}
              size="sm"
              onClick={() => {
                setShowPresets((v) => !v)
                setShowCheat(false)
                setShowCode(false)
              }}
              className="h-9 text-xs"
            >
              <BookOpen className="size-3.5" />
              常用正则库 ({REGEX_PRESETS.length})
            </Button>
            <Button
              variant={showCheat ? 'secondary' : 'outline'}
              size="sm"
              onClick={() => {
                setShowCheat((v) => !v)
                setShowPresets(false)
                setShowCode(false)
              }}
              className="h-9 text-xs"
            >
              <Sparkles className="size-3.5" />
              语法速查
            </Button>
            <Button
              variant={showCode ? 'secondary' : 'outline'}
              size="sm"
              onClick={() => {
                setShowCode((v) => !v)
                setShowPresets(false)
                setShowCheat(false)
              }}
              className="h-9 text-xs"
            >
              <Code2 className="size-3.5" />
              代码生成
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => void copyText('literal', literalStr, '正则字面量')}
              className="h-9 px-2.5 text-xs"
              title="复制 /pattern/flags"
            >
              {copiedKey === 'literal' ? <Check className="size-3.5 text-emerald-500" /> : <Copy className="size-3.5" />}
              复制
            </Button>
          </div>
        </div>

        {/* Flag 开关 + 实时状态反馈 */}
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-muted-foreground mr-1">修饰符：</span>
            {REGEX_FLAGS.map((fm) => {
              const active = flags.includes(fm.flag)
              return (
                <Tooltip key={fm.flag} content={`${fm.name}：${fm.desc}`}>
                  <button
                    type="button"
                    onClick={() => toggleFlag(fm.flag)}
                    className={cn(
                      'inline-flex h-7 items-center gap-1 rounded-lg border px-2 font-mono text-xs transition-colors',
                      active
                        ? 'border-primary bg-primary/15 text-primary font-bold'
                        : 'border-border/75 text-muted-foreground hover:text-foreground',
                    )}
                  >
                    <span>{fm.flag}</span>
                    <span className="hidden font-sans text-[11px] font-normal sm:inline">
                      {fm.name.split(' ')[0]}
                    </span>
                  </button>
                </Tooltip>
              )
            })}
          </div>

          <div className="flex items-center gap-2">
            {!execResult.valid ? (
              <span className="inline-flex items-center gap-1.5 rounded-lg bg-rose-500/15 px-2.5 py-1 font-medium text-rose-600 dark:text-rose-400">
                <AlertCircle className="size-3.5" />
                {execResult.error}
              </span>
            ) : (
              <span
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 font-mono font-semibold',
                  execResult.matches.length > 0
                    ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-400'
                    : 'bg-foreground/[0.06] text-muted-foreground',
                )}
              >
                {execResult.matches.length > 0 ? (
                  <>
                    匹配 {execResult.matches.length} 处{execResult.truncated ? '+' : ''} · {execResult.durationMs} ms
                  </>
                ) : (
                  '未匹配到内容'
                )}
              </span>
            )}
          </div>
        </div>
      </section>

      {/* ==================== 折叠面板 A：常用正则速查库 ==================== */}
      {showPresets && (
        <section className="glass space-y-3 rounded-2xl border p-4">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-1.5">
              {['全部', '通用校验', '网络开发', '日志提取', '中文专用'].map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => setPresetCat(c)}
                  className={cn(
                    'rounded-lg px-2.5 py-1 text-xs font-medium transition-colors',
                    presetCat === c
                      ? 'bg-primary text-primary-foreground'
                      : 'bg-foreground/[0.05] text-muted-foreground hover:text-foreground',
                  )}
                >
                  {c}
                </button>
              ))}
            </div>
            <div className="relative w-full sm:w-64">
              <Search className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2" />
              <input
                type="text"
                value={presetQuery}
                onChange={(e) => setPresetQuery(e.target.value)}
                placeholder="搜索手机号、邮箱、IPv4、密码…"
                className="border-border bg-card-solid/80 h-8 w-full rounded-lg border pr-3 pl-8 text-xs outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2 xl:grid-cols-3">
            {filteredPresets.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => applyPreset(p)}
                className="bg-foreground/[0.025] hover:border-primary/60 hover:bg-foreground/[0.05] flex flex-col items-start gap-1.5 rounded-xl border p-3 text-left transition-all"
              >
                <div className="flex w-full items-center justify-between gap-2">
                  <span className="text-xs font-bold">{p.name}</span>
                  <span className="bg-foreground/[0.06] text-muted-foreground rounded px-1.5 py-0.5 text-[10px]">
                    {p.category}
                  </span>
                </div>
                <code className="text-primary line-clamp-1 w-full font-mono text-[11px]">
                  /{p.pattern}/{p.flags.join('')}
                </code>
                <p className="text-muted-foreground line-clamp-2 text-[11px]">{p.desc}</p>
              </button>
            ))}
          </div>
        </section>
      )}

      {/* ==================== 折叠面板 B：语法速查小抄（点击即插入） ==================== */}
      {showCheat && (
        <section className="glass space-y-3 rounded-2xl border p-4">
          <div className="text-muted-foreground text-xs">
            点击任意语法块，自动插入到正则表达式输入框的光标位置：
          </div>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
            {(['字符类', '量词', '边界与断言', '分组与引用'] as const).map((group) => (
              <div key={group} className="space-y-1.5">
                <div className="text-xs font-semibold text-foreground">{group}</div>
                <div className="flex flex-wrap gap-1.5">
                  {REGEX_CHEATSHEET.filter((c) => c.group === group).map((item) => (
                    <button
                      key={item.token}
                      type="button"
                      onClick={() => insertToken(item.token)}
                      className="border-border/80 bg-card-solid/70 hover:border-primary/60 flex items-center gap-1.5 rounded-lg border px-2 py-1 text-[11px] transition-colors"
                    >
                      <code className="text-primary font-mono font-bold">{item.token}</code>
                      <span className="text-muted-foreground">{item.label}</span>
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* ==================== 折叠面板 C：多语言代码片段生成 ==================== */}
      {showCode && (
        <section className="glass space-y-3 rounded-2xl border p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Segmented
              size="sm"
              value={codeLang}
              onChange={(v) => setCodeLang(v as CodeLang)}
              options={[
                { value: 'js', label: 'JavaScript / TS' },
                { value: 'python', label: 'Python (re)' },
                { value: 'go', label: 'Go (regexp)' },
                { value: 'java', label: 'Java (Pattern)' },
              ]}
            />
            <Button
              variant="outline"
              size="sm"
              className="h-8 text-xs"
              onClick={() =>
                void copyText('code', buildCodeSnippet(codeLang, pattern, flags), '调用代码')
              }
            >
              {copiedKey === 'code' ? <Check className="size-3.5 text-emerald-500" /> : <Copy className="size-3.5" />}
              复制代码
            </Button>
          </div>
          <pre className="bg-foreground/[0.03] overflow-x-auto rounded-xl border p-3.5 font-mono text-xs leading-relaxed">
            {buildCodeSnippet(codeLang, pattern, flags)}
          </pre>
        </section>
      )}

      {/* ==================== 主双栏工作台 ==================== */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
        {/* 左栏：高亮预览 + 测试文本输入 */}
        <section className="flex min-w-0 flex-col gap-4">
          {/* 实时高亮结果预览 */}
          <div className="glass flex flex-col gap-2.5 rounded-2xl border p-4">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-semibold">实时匹配高亮预览</span>
              <span className="text-muted-foreground text-[11px]">
                点击任意高亮片段可在右侧定位对应捕获组
              </span>
            </div>
            <div className="bg-foreground/[0.025] min-h-[150px] max-h-[300px] overflow-auto rounded-xl border p-3.5 font-mono text-xs leading-6 whitespace-pre-wrap break-all">
              {text.length === 0 ? (
                <span className="text-muted-foreground">在下方输入测试文本，匹配结果将在此实时高亮…</span>
              ) : (
                highlightSegments.map((seg, i) => {
                  if (seg.matchIndex === null) {
                    return <span key={i}>{seg.text}</span>
                  }
                  const active = activeMatchIndex === seg.matchIndex
                  const altColor = seg.matchIndex % 2 === 1
                  if (seg.isZeroWidth) {
                    return (
                      <span
                        key={i}
                        onClick={() => {
                          setActiveMatchIndex(seg.matchIndex)
                          setRightTab('matches')
                        }}
                        title={`匹配 #${seg.matchIndex}（零宽位置）`}
                        className="bg-amber-500 mx-0.5 inline-block h-4 w-1 cursor-pointer rounded-full align-middle"
                      />
                    )
                  }
                  return (
                    <mark
                      key={i}
                      onClick={() => {
                        setActiveMatchIndex(seg.matchIndex)
                        setRightTab('matches')
                      }}
                      title={`匹配 #${seg.matchIndex}`}
                      className={cn(
                        'cursor-pointer rounded px-0.5 transition-all',
                        altColor
                          ? 'bg-indigo-500/25 text-indigo-950 dark:bg-indigo-400/30 dark:text-indigo-100'
                          : 'bg-emerald-500/25 text-emerald-950 dark:bg-emerald-400/30 dark:text-emerald-100',
                        active && 'ring-primary ring-2 font-bold',
                      )}
                    >
                      {seg.text}
                    </mark>
                  )
                })
              )}
            </div>
          </div>

          {/* 测试文本编辑区 */}
          <div className="glass flex flex-col gap-2.5 rounded-2xl border p-4">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-semibold">测试文本</span>
              <div className="flex items-center gap-2 text-xs">
                <span className="text-muted-foreground font-mono">
                  {text.length} 字符 · {text ? text.split('\n').length : 0} 行
                </span>
                <button
                  type="button"
                  onClick={() => setText('')}
                  className="text-muted-foreground hover:text-rose-500"
                >
                  清空
                </button>
              </div>
            </div>
            <textarea
              rows={9}
              value={text}
              onChange={(e) => setText(e.target.value)}
              spellCheck={false}
              placeholder="在此输入或粘贴需要测试的多行文本、日志、代码或表单数据…"
              className="border-border bg-card-solid/75 focus:border-primary/60 w-full resize-y rounded-xl border p-3.5 font-mono text-xs leading-relaxed outline-none"
            />
          </div>
        </section>

        {/* 右栏：4 大分析面板 */}
        <section className="glass flex min-w-0 flex-col gap-3.5 rounded-2xl border p-4">
          <Segmented
            size="sm"
            value={rightTab}
            onChange={(v) => setRightTab(v as RightTab)}
            options={[
              { value: 'matches', label: `匹配分组 (${execResult.matches.length})` },
              { value: 'replace', label: '替换与拆分' },
              { value: 'explain', label: '语法解析' },
              { value: 'tests', label: `用例 (${unitPassedCount}/${unitCases.length})` },
            ]}
          />

          {/* ==================== Tab 1: 匹配与捕获组详情 ==================== */}
          {rightTab === 'matches' && (
            <div className="flex flex-col gap-3">
              {execResult.matches.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 text-xs">
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-7 px-2.5 text-[11px]"
                    onClick={() =>
                      void copyText(
                        'all-matches',
                        execResult.matches.map((m) => m.match).join('\n'),
                        '全部匹配结果',
                      )
                    }
                  >
                    <Copy className="size-3" />
                    按行复制全部
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-7 px-2.5 text-[11px]"
                    onClick={() =>
                      void copyText(
                        'uniq-matches',
                        [...new Set(execResult.matches.map((m) => m.match))].join('\n'),
                        '去重后匹配结果',
                      )
                    }
                  >
                    去重复制
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-7 px-2.5 text-[11px]"
                    onClick={() =>
                      void copyText(
                        'json-matches',
                        JSON.stringify(
                          execResult.matches.map((m) => ({
                            match: m.match,
                            range: [m.start, m.end],
                            groups: m.groups.map((g) => ({
                              index: g.index,
                              name: g.name,
                              value: g.value,
                            })),
                          })),
                          null,
                          2,
                        ),
                        '匹配 JSON',
                      )
                    }
                  >
                    复制 JSON
                  </Button>
                </div>
              )}

              <div className="max-h-[480px] space-y-2.5 overflow-y-auto pr-0.5">
                {execResult.matches.length === 0 ? (
                  <div className="text-muted-foreground flex flex-col items-center justify-center gap-2 py-16 text-xs">
                    <Layers className="size-7 opacity-40" />
                    <span>{pattern ? '当前文本中没有匹配项' : '请输入正则表达式'}</span>
                  </div>
                ) : (
                  execResult.matches.map((m) => {
                    const active = activeMatchIndex === m.index
                    return (
                      <div
                        key={`${m.index}-${m.start}`}
                        onClick={() => setActiveMatchIndex(m.index)}
                        className={cn(
                          'bg-foreground/[0.025] cursor-pointer space-y-2 rounded-xl border p-3 text-xs transition-all',
                          active ? 'border-primary ring-primary/25 ring-2' : 'hover:border-border',
                        )}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="flex items-center gap-1.5 font-semibold">
                            <span
                              className={cn(
                                'rounded px-1.5 py-0.5 font-mono text-[10px] font-bold',
                                m.index % 2 === 1
                                  ? 'bg-indigo-500/15 text-indigo-600 dark:text-indigo-400'
                                  : 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400',
                              )}
                            >
                              匹配 #{m.index}
                            </span>
                            <span className="text-muted-foreground font-mono text-[11px]">
                              [{m.start}, {m.end}]（{m.end - m.start} 字符）
                            </span>
                          </span>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation()
                              void copyText(`m-${m.index}`, m.match, `匹配 #${m.index}`)
                            }}
                            className="text-muted-foreground hover:text-foreground"
                            title="复制此匹配"
                          >
                            <Copy className="size-3.5" />
                          </button>
                        </div>

                        <div className="bg-card-solid/75 rounded-lg border px-2.5 py-1.5 font-mono text-xs break-all">
                          {m.match === '' ? (
                            <span className="text-amber-600 dark:text-amber-400 italic">（零宽匹配位置）</span>
                          ) : (
                            m.match
                          )}
                        </div>

                        {m.groups.length > 0 && (
                          <div className="space-y-1 border-t pt-2">
                            {m.groups.map((g) => (
                              <div
                                key={g.index}
                                className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-foreground/[0.03] px-2 py-1 font-mono text-[11px]"
                              >
                                <span className="flex items-center gap-1.5">
                                  <span className="text-primary font-bold">${g.index}</span>
                                  {g.name && (
                                    <span className="bg-violet-500/15 text-violet-600 dark:text-violet-400 rounded px-1.5 py-0.5 text-[10px] font-semibold">
                                      {g.name}
                                    </span>
                                  )}
                                  {g.start !== undefined && g.end !== undefined && (
                                    <span className="text-muted-foreground text-[10px]">
                                      [{g.start},{g.end}]
                                    </span>
                                  )}
                                </span>
                                <span className="max-w-[65%] truncate text-foreground" title={g.value}>
                                  {g.value === undefined ? (
                                    <em className="text-muted-foreground">undefined</em>
                                  ) : (
                                    g.value
                                  )}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )
                  })
                )}
              </div>
            </div>
          )}

          {/* ==================== Tab 2: 替换与拆分预览 ==================== */}
          {rightTab === 'replace' && (
            <div className="space-y-4">
              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="flex items-center gap-1.5 font-semibold">
                    <Replace className="text-primary size-3.5" />
                    替换模板（支持 $&amp;、$1、$2、$&lt;name&gt;）
                  </span>
                  <div className="flex items-center gap-1">
                    {['$&', '$1', '$2'].map((tok) => (
                      <button
                        key={tok}
                        type="button"
                        onClick={() => setReplacement((r) => r + tok)}
                        className="border-border rounded border px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground hover:text-primary"
                      >
                        {tok}
                      </button>
                    ))}
                  </div>
                </div>
                <input
                  type="text"
                  value={replacement}
                  onChange={(e) => setReplacement(e.target.value)}
                  placeholder="输入替换内容，留空表示删除匹配项…"
                  className="border-border bg-card-solid/80 focus:border-primary/60 h-9 w-full rounded-xl border px-3 font-mono text-xs outline-none"
                />
                <div className="flex items-center justify-between text-xs">
                  <span className="text-muted-foreground">替换结果预览：</span>
                  <div className="flex items-center gap-1.5">
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-7 px-2 text-xs"
                      onClick={() => void copyText('replaced', execResult.replacedText, '替换结果')}
                    >
                      <Copy className="size-3" />
                      复制
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-7 px-2 text-xs"
                      onClick={() =>
                        downloadBlob(
                          new Blob([execResult.replacedText], { type: 'text/plain;charset=utf-8' }),
                          'regex-replaced.txt',
                        )
                      }
                    >
                      <Download className="size-3" />
                      下载
                    </Button>
                  </div>
                </div>
                <pre className="bg-foreground/[0.03] max-h-48 overflow-auto rounded-xl border p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap break-all">
                  {execResult.replacedText || '(空)'}
                </pre>
              </div>

              <div className="space-y-2 border-t pt-3">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold">拆分预览（String.split · 共 {execResult.splitParts.length} 段）</span>
                </div>
                <div className="max-h-44 space-y-1 overflow-y-auto">
                  {execResult.splitParts.map((part, idx) => (
                    <div
                      key={idx}
                      className="bg-foreground/[0.025] flex items-start gap-2 rounded-lg border px-2.5 py-1.5 font-mono text-[11px]"
                    >
                      <span className="text-muted-foreground shrink-0">[{idx}]</span>
                      <span className="break-all">
                        {part === '' ? <em className="text-muted-foreground">(空字符串)</em> : part}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* ==================== Tab 3: 语法中文自动解析 ==================== */}
          {rightTab === 'explain' && (
            <div className="max-h-[500px] space-y-1.5 overflow-y-auto pr-0.5">
              {explainTokens.length === 0 ? (
                <div className="text-muted-foreground py-16 text-center text-xs">
                  输入正则表达式后自动逐项解析中文含义
                </div>
              ) : (
                explainTokens.map((tok, i) => (
                  <div
                    key={i}
                    className="bg-foreground/[0.02] flex items-start gap-2.5 rounded-xl border px-3 py-2 text-xs"
                    style={{ marginLeft: `${Math.min(tok.depth, 5) * 14}px` }}
                  >
                    <code
                      className={cn(
                        'shrink-0 rounded-md px-2 py-0.5 font-mono text-[11px] font-bold',
                        TOKEN_BADGE_CLS[tok.category],
                      )}
                    >
                      {tok.raw}
                    </code>
                    <span className="text-foreground/85 leading-relaxed">{tok.desc}</span>
                  </div>
                ))
              )}
            </div>
          )}

          {/* ==================== Tab 4: 单元测试批量断言 ==================== */}
          {rightTab === 'tests' && (
            <div className="space-y-3">
              <div className="flex items-center justify-between text-xs">
                <span className="flex items-center gap-1.5 font-semibold">
                  <FlaskConical className="text-primary size-3.5" />
                  批量断言用例校验
                </span>
                <span
                  className={cn(
                    'inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-mono text-[11px] font-bold',
                    unitCases.length > 0 && unitPassedCount === unitCases.length
                      ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                      : 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
                  )}
                >
                  <ListChecks className="size-3" />
                  {unitPassedCount} / {unitCases.length} 通过
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  value={newCaseInput}
                  onChange={(e) => setNewCaseInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && newCaseInput.trim()) {
                      e.preventDefault()
                      setUnitCases((prev) => [
                        ...prev,
                        { id: `${Date.now()}`, input: newCaseInput, expectMatch: newCaseExpect },
                      ])
                      setNewCaseInput('')
                    }
                  }}
                  placeholder="输入测试字符串…"
                  className="border-border bg-card-solid/80 h-9 min-w-[160px] flex-1 rounded-xl border px-3 font-mono text-xs outline-none"
                />
                <select
                  value={newCaseExpect ? 'yes' : 'no'}
                  onChange={(e) => setNewCaseExpect(e.target.value === 'yes')}
                  className="border-border bg-card-solid/80 h-9 rounded-xl border px-2.5 text-xs outline-none"
                >
                  <option value="yes">期望：应匹配</option>
                  <option value="no">期望：不应匹配</option>
                </select>
                <Button
                  variant="primary"
                  size="sm"
                  className="h-9"
                  disabled={!newCaseInput}
                  onClick={() => {
                    setUnitCases((prev) => [
                      ...prev,
                      { id: `${Date.now()}`, input: newCaseInput, expectMatch: newCaseExpect },
                    ])
                    setNewCaseInput('')
                  }}
                >
                  <Plus className="size-3.5" />
                  添加
                </Button>
              </div>

              <div className="max-h-96 space-y-2 overflow-y-auto">
                {unitResults.map((c) => (
                  <div
                    key={c.id}
                    className={cn(
                      'flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs',
                      c.passed
                        ? 'border-emerald-500/35 bg-emerald-500/[0.05]'
                        : 'border-rose-500/35 bg-rose-500/[0.05]',
                    )}
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      {c.passed ? (
                        <CheckCircle2 className="size-4 shrink-0 text-emerald-500" />
                      ) : (
                        <XCircle className="size-4 shrink-0 text-rose-500" />
                      )}
                      <div className="min-w-0">
                        <div className="truncate font-mono" title={c.input}>
                          {c.input}
                        </div>
                        <div className="text-muted-foreground text-[11px]">
                          期望：{c.expectMatch ? '匹配' : '不匹配'} · 实际：{c.actual ? '匹配' : '不匹配'}
                        </div>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setUnitCases((prev) => prev.filter((x) => x.id !== c.id))}
                      className="text-muted-foreground hover:text-rose-500 shrink-0 p-1"
                      aria-label="删除用例"
                    >
                      <Trash2 className="size-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  )
}
