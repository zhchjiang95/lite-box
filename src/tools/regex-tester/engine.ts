import type {
  CaptureGroupItem,
  ExplainToken,
  RegexExecResult,
  RegexFlag,
  RegexMatchItem,
} from './types'

const MAX_MATCHES = 2000

/** 执行正则匹配、捕获组提取、替换预览与拆分预览（内置零宽死循环与上限保护） */
export function runRegexTest(
  pattern: string,
  flags: RegexFlag[],
  text: string,
  replacement: string,
): RegexExecResult {
  if (!pattern) {
    return {
      valid: true,
      error: null,
      durationMs: 0,
      matches: [],
      truncated: false,
      replacedText: text,
      splitParts: text ? [text] : [],
    }
  }

  const flagStr = [...new Set(flags)].join('')
  try {
    new RegExp(pattern, flagStr)
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : '正则表达式语法错误',
      durationMs: 0,
      matches: [],
      truncated: false,
      replacedText: text,
      splitParts: [],
    }
  }

  const t0 = performance.now()
  const matches: RegexMatchItem[] = []
  let truncated = false

  // 自动附加 d 标志（若运行环境支持）以获得精准子分组索引
  let execRegex: RegExp
  try {
    const execFlags = flagStr.includes('d') ? flagStr : `${flagStr}d`
    execRegex = new RegExp(pattern, execFlags)
  } catch {
    execRegex = new RegExp(pattern, flagStr)
  }

  if (execRegex.global) {
    let safety = 0
    let m: RegExpExecArray | null
    while ((m = execRegex.exec(text)) !== null) {
      matches.push(buildMatchItem(m, matches.length + 1))
      if (m[0].length === 0) {
        execRegex.lastIndex += 1
      }
      safety += 1
      if (safety >= MAX_MATCHES) {
        truncated = true
        break
      }
      if (execRegex.lastIndex > text.length) break
    }
  } else {
    const m = execRegex.exec(text)
    if (m) {
      matches.push(buildMatchItem(m, 1))
    }
  }

  let replacedText = text
  let splitParts: string[] = []
  try {
    const replaceRe = new RegExp(pattern, flagStr)
    replacedText = text.replace(replaceRe, replacement)
    const splitRe = new RegExp(pattern, flagStr.replace(/g/g, ''))
    splitParts = text.split(splitRe).slice(0, 500)
  } catch {
    // 忽略异常
  }

  return {
    valid: true,
    error: null,
    durationMs: Math.round((performance.now() - t0) * 100) / 100,
    matches,
    truncated,
    replacedText,
    splitParts,
  }
}

function buildMatchItem(m: RegExpExecArray, index: number): RegexMatchItem {
  const start = m.index
  const end = start + m[0].length
  const indices = (m as RegExpExecArray & { indices?: ([number, number] | undefined)[] }).indices
  const groupIndices = (
    m as RegExpExecArray & { indices?: { groups?: Record<string, [number, number] | undefined> } }
  ).indices?.groups

  // 建立编号与命名组的映射（按索引位置对齐）
  const namedBySpan = new Map<string, string>()
  if (groupIndices) {
    for (const [gName, span] of Object.entries(groupIndices)) {
      if (span) namedBySpan.set(`${span[0]}:${span[1]}`, gName)
    }
  }
  const namedValues = m.groups ? Object.entries(m.groups) : []
  const usedNames = new Set<string>()

  const groups: CaptureGroupItem[] = []
  for (let i = 1; i < m.length; i++) {
    const span = indices?.[i]
    let gName: string | undefined
    if (span) {
      gName = namedBySpan.get(`${span[0]}:${span[1]}`)
    }
    if (!gName && namedValues.length > 0) {
      const found = namedValues.find(([k, v]) => !usedNames.has(k) && v === m[i])
      if (found) gName = found[0]
    }
    if (gName) usedNames.add(gName)

    groups.push({
      index: i,
      name: gName,
      value: m[i],
      start: span?.[0],
      end: span?.[1],
    })
  }

  return { index, match: m[0], start, end, groups }
}

/** 将原文切分为高亮片段（支持零宽匹配标记与紧邻匹配双色交替） */
export interface HighlightSegment {
  text: string
  matchIndex: number | null // 1-based match index, null = 普通文本
  isZeroWidth?: boolean
}

export function buildHighlightSegments(text: string, matches: RegexMatchItem[]): HighlightSegment[] {
  if (!text) return []
  if (matches.length === 0) return [{ text, matchIndex: null }]

  const segments: HighlightSegment[] = []
  let cursor = 0

  for (const m of matches) {
    if (m.start < cursor) continue
    if (m.start > cursor) {
      segments.push({ text: text.slice(cursor, m.start), matchIndex: null })
    }
    if (m.end === m.start) {
      segments.push({ text: '', matchIndex: m.index, isZeroWidth: true })
    } else {
      segments.push({ text: text.slice(m.start, m.end), matchIndex: m.index })
      cursor = m.end
    }
  }
  if (cursor < text.length) {
    segments.push({ text: text.slice(cursor), matchIndex: null })
  }
  return segments
}

/** 零依赖正则语法中文词法解析器 */
export function explainRegexPattern(pattern: string): ExplainToken[] {
  const tokens: ExplainToken[] = []
  let i = 0
  let depth = 0
  let groupCount = 0

  const escapeMap: Record<string, string> = {
    d: '匹配任意数字 (0-9)',
    D: '匹配任意非数字字符',
    w: '匹配字母、数字或下划线 [A-Za-z0-9_]',
    W: '匹配非单词字符',
    s: '匹配任意空白字符（空格、制表符、换行）',
    S: '匹配任意非空白字符',
    b: '单词边界（不消耗字符）',
    B: '非单词边界',
    n: '换行符 (LF)',
    r: '回车符 (CR)',
    t: '水平制表符 (Tab)',
  }

  while (i < pattern.length) {
    const ch = pattern[i]

    // 1. 转义序列
    if (ch === '\\' && i + 1 < pattern.length) {
      const next = pattern[i + 1]
      if (next === 'u' && /^u[0-9a-fA-F]{4}/.test(pattern.slice(i + 1))) {
        const raw = pattern.slice(i, i + 6)
        const cp = parseInt(raw.slice(2), 16)
        tokens.push({
          raw,
          category: 'escape',
          desc: `Unicode 字符 U+${raw.slice(2).toUpperCase()}（${String.fromCharCode(cp)}）`,
          depth,
        })
        i += 6
        continue
      }
      if (next === 'p' || next === 'P') {
        const endBrace = pattern.indexOf('}', i + 2)
        if (pattern[i + 2] === '{' && endBrace !== -1) {
          const raw = pattern.slice(i, endBrace + 1)
          tokens.push({
            raw,
            category: 'escape',
            desc: `${next === 'p' ? '匹配' : '排除'} Unicode 属性 ${raw.slice(3, -1)}`,
            depth,
          })
          i = endBrace + 1
          continue
        }
      }
      if (/\d/.test(next) && next !== '0') {
        const raw = `\\${next}`
        tokens.push({ raw, category: 'group', desc: `反向引用第 ${next} 个捕获组的内容`, depth })
        i += 2
        continue
      }
      const raw = `\\${next}`
      tokens.push({
        raw,
        category: next === 'b' || next === 'B' ? 'anchor' : 'escape',
        desc: escapeMap[next] || `转义匹配字面字符 "${next}"`,
        depth,
      })
      i += 2
      continue
    }

    // 2. 字符集 [...]
    if (ch === '[') {
      let j = i + 1
      if (pattern[j] === '^') j++
      if (pattern[j] === ']') j++
      while (j < pattern.length && pattern[j] !== ']') {
        if (pattern[j] === '\\') j++
        j++
      }
      const raw = pattern.slice(i, Math.min(pattern.length, j + 1))
      const negated = raw.startsWith('[^')
      const inner = raw.slice(negated ? 2 : 1, raw.endsWith(']') ? -1 : undefined)
      tokens.push({
        raw,
        category: 'charset',
        desc: negated ? `排除字符集：匹配除 "${inner}" 以外的任意单个字符` : `字符集：匹配 "${inner}" 中的任意单个字符`,
        depth,
      })
      i = j + 1
      continue
    }

    // 3. 分组与环视断言 (...)
    if (ch === '(') {
      if (pattern.startsWith('(?:', i)) {
        tokens.push({ raw: '(?:', category: 'group', desc: '非捕获组开始（仅分组不计入 $1/$2）', depth })
        depth++
        i += 3
        continue
      }
      if (pattern.startsWith('(?=', i)) {
        tokens.push({ raw: '(?=', category: 'anchor', desc: '正向先行断言：要求右侧紧跟该模式', depth })
        depth++
        i += 3
        continue
      }
      if (pattern.startsWith('(?!', i)) {
        tokens.push({ raw: '(?!', category: 'anchor', desc: '负向先行断言：要求右侧不能紧跟该模式', depth })
        depth++
        i += 3
        continue
      }
      if (pattern.startsWith('(?<=', i)) {
        tokens.push({ raw: '(?<=', category: 'anchor', desc: '正向后行断言：要求左侧紧邻该模式', depth })
        depth++
        i += 4
        continue
      }
      if (pattern.startsWith('(?<!', i)) {
        tokens.push({ raw: '(?<!', category: 'anchor', desc: '负向后行断言：要求左侧不能紧邻该模式', depth })
        depth++
        i += 4
        continue
      }
      const namedMatch = /^\(\?<([A-Za-z_$][\w$]*)>/.exec(pattern.slice(i))
      if (namedMatch) {
        groupCount++
        tokens.push({
          raw: namedMatch[0],
          category: 'group',
          desc: `命名捕获组 #${groupCount}「${namedMatch[1]}」开始`,
          depth,
        })
        depth++
        i += namedMatch[0].length
        continue
      }
      groupCount++
      tokens.push({ raw: '(', category: 'group', desc: `捕获组 #${groupCount} ($${groupCount}) 开始`, depth })
      depth++
      i += 1
      continue
    }

    if (ch === ')') {
      depth = Math.max(0, depth - 1)
      tokens.push({ raw: ')', category: 'group', desc: '分组 / 断言结束', depth })
      i += 1
      continue
    }

    // 4. 锚点与运算符
    if (ch === '^') {
      tokens.push({ raw: '^', category: 'anchor', desc: '匹配开头（开启 m 标志时匹配每行行首）', depth })
      i += 1
      continue
    }
    if (ch === '$') {
      tokens.push({ raw: '$', category: 'anchor', desc: '匹配结尾（开启 m 标志时匹配每行行尾）', depth })
      i += 1
      continue
    }
    if (ch === '.') {
      tokens.push({ raw: '.', category: 'charset', desc: '匹配除换行符外的任意单个字符（开启 s 则含换行）', depth })
      i += 1
      continue
    }
    if (ch === '|') {
      tokens.push({ raw: '|', category: 'operator', desc: '分支「或」：匹配左侧或右侧任一表达式', depth })
      i += 1
      continue
    }

    // 5. 量词
    if (ch === '*' || ch === '+' || ch === '?') {
      const lazy = pattern[i + 1] === '?'
      const raw = lazy ? `${ch}?` : ch
      const baseDesc =
        ch === '*'
          ? '匹配前一项 0 次或多次'
          : ch === '+'
            ? '匹配前一项 1 次或多次'
            : '匹配前一项 0 次或 1 次（可选）'
      tokens.push({
        raw,
        category: 'quantifier',
        desc: lazy ? `${baseDesc}（懒惰模式：尽可能少匹配）` : baseDesc,
        depth,
      })
      i += lazy ? 2 : 1
      continue
    }

    if (ch === '{') {
      const qm = /^\{(\d+)(?:,(\d*))?\}(\?)?/.exec(pattern.slice(i))
      if (qm) {
        const [raw, minStr, maxStr, lazy] = qm
        let desc = ''
        if (maxStr === undefined) desc = `精确重复前一项 ${minStr} 次`
        else if (maxStr === '') desc = `重复前一项至少 ${minStr} 次`
        else desc = `重复前一项 ${minStr} 到 ${maxStr} 次`
        if (lazy) desc += '（懒惰模式）'
        tokens.push({ raw, category: 'quantifier', desc, depth })
        i += raw.length
        continue
      }
    }

    // 6. 合并连续普通字面字符，减少冗余噪音
    let litEnd = i + 1
    while (
      litEnd < pattern.length &&
      !'\\[]()^$.|*+?{}'.includes(pattern[litEnd])
    ) {
      // 如果下一个字符后紧跟量词，单独留给量词修饰
      if (litEnd + 1 < pattern.length && '*+?{'.includes(pattern[litEnd + 1])) break
      litEnd++
    }
    const raw = pattern.slice(i, litEnd)
    tokens.push({ raw, category: 'literal', desc: `精确匹配字面文本 "${raw}"`, depth })
    i = litEnd
  }

  return tokens
}

/** 生成多语言调用代码片段 */
export function buildCodeSnippet(
  lang: 'js' | 'python' | 'go' | 'java',
  pattern: string,
  flags: RegexFlag[],
): string {
  const flagStr = [...new Set(flags)].join('')
  const jsEscaped = pattern.replace(/(?<!\\)\//g, '\\/')
  const strEscaped = pattern.replace(/\\/g, '\\\\').replace(/"/g, '\\"')

  if (lang === 'js') {
    return `const regex = /${jsEscaped}/${flagStr};\nconst matches = [...text.matchAll(/${jsEscaped}/${flagStr.includes('g') ? flagStr : `${flagStr}g`})];\nconsole.log(matches.map((m) => ({ match: m[0], groups: m.groups })));`
  }
  if (lang === 'python') {
    const pyFlags = [
      flags.includes('i') ? 're.IGNORECASE' : '',
      flags.includes('m') ? 're.MULTILINE' : '',
      flags.includes('s') ? 're.DOTALL' : '',
    ].filter(Boolean)
    const pyPattern = pattern.replace(/\(\?<([A-Za-z_]\w*)>/g, '(?P<$1>')
    return `import re\n\npattern = re.compile(r"""${pyPattern}"""${pyFlags.length ? `, ${pyFlags.join(' | ')}` : ''})\nfor m in pattern.finditer(text):\n    print(m.group(0), m.groupdict())`
  }
  if (lang === 'go') {
    const inlineFlags = [
      flags.includes('i') ? 'i' : '',
      flags.includes('m') ? 'm' : '',
      flags.includes('s') ? 's' : '',
    ].join('')
    const goPattern = `${inlineFlags ? `(?${inlineFlags})` : ''}${pattern.replace(/\(\?<([A-Za-z_]\w*)>/g, '(?P<$1>')}`
    return `package main\n\nimport (\n\t"fmt"\n\t"regexp"\n)\n\nfunc main() {\n\tre := regexp.MustCompile(\`${goPattern.replace(/`/g, '` + "`" + `')}\`)\n\tfmt.Println(re.FindAllStringSubmatch(text, -1))\n}`
  }
  return `import java.util.regex.*;\n\nPattern pattern = Pattern.compile("${strEscaped}");\nMatcher matcher = pattern.matcher(text);\nwhile (matcher.find()) {\n    System.out.println(matcher.group(0));\n}`
}
