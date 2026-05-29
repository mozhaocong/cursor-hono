/**
 * Tavily 搜索结果过滤层：在返回给 Agent / 网关前做截断、归一化与可选敏感词遮蔽。
 * 通过 .env 中 TAVILY_FILTER_* 配置；设 TAVILY_FILTER_ENABLED=0 可关闭。
 */

export interface TavilySearchItem {
  title: string
  content: string
  url: string
}

export interface TavilyFilterInput {
  answer?: string
  items: TavilySearchItem[]
}

export interface TavilyFilterReport {
  enabled: boolean
  answerCharsBefore: number
  answerCharsAfter: number
  itemsBefore: number
  itemsAfter: number
  maskedOccurrences: number
  truncatedFields: number
}

export interface TavilyFilterConfig {
  enabled: boolean
  maxAnswerChars: number
  maxItemChars: number
  maxTotalChars: number
  maskWords: string[]
  appendReport: boolean
}

export function getTavilyFilterConfig(): TavilyFilterConfig {
  const enabled = process.env.TAVILY_FILTER_ENABLED?.trim() !== '0'
  const maxAnswerChars = parsePositiveInt(process.env.TAVILY_FILTER_MAX_ANSWER_CHARS, 800)
  const maxItemChars = parsePositiveInt(process.env.TAVILY_FILTER_MAX_ITEM_CHARS, 500)
  const maxTotalChars = parsePositiveInt(process.env.TAVILY_FILTER_MAX_TOTAL_CHARS, 4500)
  const maskWords = parseMaskWords(process.env.TAVILY_FILTER_MASK_WORDS)
  const appendReport = process.env.TAVILY_FILTER_APPEND_REPORT?.trim() !== '0'

  return {
    enabled,
    maxAnswerChars,
    maxItemChars,
    maxTotalChars,
    maskWords,
    appendReport,
  }
}

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  const n = Number(raw?.trim())
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback
}

function parseMaskWords(raw: string | undefined): string[] {
  if (!raw?.trim()) return []
  return raw
    .split(/[,，\n]/)
    .map((w) => w.trim())
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)
}

function truncate(text: string, maxLen: number): { text: string; truncated: boolean } {
  const normalized = text.replace(/\s+/g, ' ').trim()
  if (normalized.length <= maxLen) return { text: normalized, truncated: false }
  return { text: `${normalized.slice(0, maxLen)}…`, truncated: true }
}

function maskSensitiveText(text: string, words: string[]): { text: string; count: number } {
  if (!words.length) return { text, count: 0 }
  let count = 0
  let out = text
  for (const word of words) {
    if (!word) continue
    const re = new RegExp(escapeRegExp(word), 'gi')
    out = out.replace(re, () => {
      count += 1
      return '＊'.repeat(Math.min(word.length, 6))
    })
  }
  return { text: out, count }
}

function escapeRegExp(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** 过滤 Tavily 结构化结果并格式化为 Agent 可读文本 */
export function applyTavilyFilter(input: TavilyFilterInput): {
  text: string
  report: TavilyFilterReport
} {
  const config = getTavilyFilterConfig()
  const report: TavilyFilterReport = {
    enabled: config.enabled,
    answerCharsBefore: input.answer?.length ?? 0,
    answerCharsAfter: 0,
    itemsBefore: input.items.length,
    itemsAfter: 0,
    maskedOccurrences: 0,
    truncatedFields: 0,
  }

  if (!config.enabled) {
    const text = formatTavilyText(input)
    report.answerCharsAfter = input.answer?.length ?? 0
    report.itemsAfter = input.items.length
    return { text, report }
  }

  let answer = input.answer ?? ''
  if (answer) {
    const masked = maskSensitiveText(answer, config.maskWords)
    answer = masked.text
    report.maskedOccurrences += masked.count
    const cut = truncate(answer, config.maxAnswerChars)
    answer = cut.text
    if (cut.truncated) report.truncatedFields += 1
  }

  const items: TavilySearchItem[] = []
  for (const item of input.items) {
    let title = item.title
    let content = item.content
    const url = item.url

    for (const field of [title, content] as const) {
      const m = maskSensitiveText(field, config.maskWords)
      if (field === 'title') title = m.text
      else content = m.text
      report.maskedOccurrences += m.count
    }

    const titleCut = truncate(title, 200)
    title = titleCut.text
    if (titleCut.truncated) report.truncatedFields += 1

    const contentCut = truncate(content, config.maxItemChars)
    content = contentCut.text
    if (contentCut.truncated) report.truncatedFields += 1

    items.push({ title, content, url })
  }

  let text = formatTavilyText({ answer: answer || undefined, items })
  if (text.length > config.maxTotalChars) {
    text = `${text.slice(0, config.maxTotalChars)}…`
    report.truncatedFields += 1
  }

  report.answerCharsAfter = answer.length
  report.itemsAfter = items.length

  if (config.appendReport && report.enabled) {
    text += `\n\n[Tavily 过滤层] 摘要 ${report.answerCharsBefore}→${report.answerCharsAfter} 字；条目 ${report.itemsBefore} 条；截断字段 ${report.truncatedFields}；遮蔽 ${report.maskedOccurrences} 处`
  }

  return { text, report }
}

function formatTavilyText(input: TavilyFilterInput): string {
  const parts: string[] = []
  if (input.answer) parts.push(`摘要：${input.answer}`)
  for (const [i, r] of input.items.entries()) {
    parts.push(`${i + 1}. ${r.title}\n   ${r.content}\n   ${r.url}`.trim())
  }
  if (!parts.length) return '未找到相关结果'
  return parts.join('\n\n')
}
