/** 工具返回中的元数据，供流程图 / Trace 展示数据来源 */

import type { TavilyFilterReport } from './tavilyFilter'

export interface TavilyFilterMeta {
  enabled: boolean
  truncatedFields: number
  maskedOccurrences: number
}

export interface ToolResultMeta {
  provider: string
  label: string
  tavilyFilter?: TavilyFilterMeta
  /** QuickRouter 敏感词兜底搜索 */
  searchFallback?: boolean
  primarySearchProvider?: string
}

export interface WrappedToolResult {
  _toolMeta: ToolResultMeta
  content: string
}

export const WEB_SEARCH_PROVIDER_LABELS: Record<string, string> = {
  quickrouter: 'QuickRouter 联网搜索',
  tavily: 'Tavily Search',
}

export const WEATHER_PROVIDER_META: ToolResultMeta = {
  provider: 'open-meteo',
  label: 'Open-Meteo 气象 API',
}

export function wrapToolTextResult(meta: ToolResultMeta, content: string): string {
  const payload: WrappedToolResult = { _toolMeta: meta, content }
  return JSON.stringify(payload)
}

export function wrapTavilyToolResult(content: string, report: TavilyFilterReport): string {
  return wrapToolTextResult(
    {
      provider: 'tavily',
      label: WEB_SEARCH_PROVIDER_LABELS.tavily,
      tavilyFilter: {
        enabled: report.enabled,
        truncatedFields: report.truncatedFields,
        maskedOccurrences: report.maskedOccurrences,
      },
    },
    content
  )
}

export function parseToolMetaFromOutput(output: unknown): ToolResultMeta | null {
  if (output == null) return null
  const raw = typeof output === 'string' ? output : String(output)
  try {
    const parsed = JSON.parse(raw) as {
      _toolMeta?: ToolResultMeta
      _weatherCard?: boolean
    }
    if (parsed._toolMeta?.label) return parsed._toolMeta
    if (parsed._weatherCard) return WEATHER_PROVIDER_META
  } catch {
    /* 纯文本旧格式 */
  }
  if (raw.includes('【Tavily')) {
    return { provider: 'tavily', label: WEB_SEARCH_PROVIDER_LABELS.tavily }
  }
  return null
}

export function toolResultPreview(output: unknown, maxLen = 80): string {
  if (output == null) return ''
  const raw = typeof output === 'string' ? output : String(output)
  try {
    const parsed = JSON.parse(raw) as {
      _toolMeta?: ToolResultMeta
      content?: string
      summary?: string
      _weatherCard?: boolean
    }
    if (typeof parsed.content === 'string') {
      return truncate(parsed.content, maxLen)
    }
    if (typeof parsed.summary === 'string') {
      return truncate(parsed.summary, maxLen)
    }
  } catch {
    /* fall through */
  }
  return truncate(raw, maxLen)
}

function truncate(s: string, maxLen: number) {
  return s.length > maxLen ? `${s.slice(0, maxLen)}…` : s
}
