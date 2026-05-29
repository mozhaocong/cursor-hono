import { formatOpenAICompatError, getOpenAIApiKey, getOpenAIBaseURL } from '../openai'

const SEARCH_TIMEOUT_MS = 60_000

/** QuickRouter 是否可用（配置了 quickrouter 的 OPENAI_BASE_URL） */
export function isQuickRouterWebSearchAvailable(): boolean {
  const base = getOpenAIBaseURL() ?? ''
  return /quickrouter/i.test(base)
}

/** QuickRouter 联网搜索专用模型（见 https://api.quickrouter.ai 文档） */
export function getQuickRouterWebSearchModel(): string {
  return process.env.QUICKROUTER_WEB_SEARCH_MODEL?.trim() || 'gpt-4o-search-preview'
}

/**
 * 调用 QuickRouter Chat Completions 内置联网搜索
 * @see https://api.quickrouter.ai/v1/chat/completions + web_search_options
 */
export async function searchWithQuickRouter(query: string): Promise<string> {
  const baseURL = getOpenAIBaseURL()
  const apiKey = getOpenAIApiKey()
  if (!baseURL || !apiKey) {
    throw new Error('缺少 OPENAI_BASE_URL 或 OPENAI_API_KEY')
  }

  const url = `${baseURL.replace(/\/$/, '')}/chat/completions`
  const model = getQuickRouterWebSearchModel()

  const res = await fetchWithTimeout(url, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model,
      web_search_options: {},
      messages: [
        {
          role: 'user',
          content: `请联网搜索并简要总结以下问题，用中文回答，可注明关键信息来源：\n${query}`,
        },
      ],
    }),
  })

  const raw = await res.text()
  if (!res.ok) {
    throw new Error(formatOpenAICompatError(res.status, raw))
  }

  let data: {
    choices?: Array<{
      message?: {
        content?: string | Array<{ type?: string; text?: string }>
        annotations?: Array<{
          type?: string
          url_citation?: { title?: string; url?: string }
        }>
      }
    }>
  }

  try {
    data = JSON.parse(raw) as typeof data
  } catch {
    throw new Error(`QuickRouter 响应解析失败: ${raw.slice(0, 200)}`)
  }

  const message = data.choices?.[0]?.message
  const text = extractMessageText(message?.content)
  if (!text) throw new Error('QuickRouter 返回空内容')

  const citations = formatCitations(message?.annotations)
  if (citations) {
    return `【QuickRouter 联网检索 · ${model}】\n${text}\n\n参考来源：\n${citations}`
  }

  return `【QuickRouter 联网检索 · ${model}】\n${text}`
}

function extractMessageText(
  content: string | Array<{ type?: string; text?: string }> | undefined,
): string {
  if (!content) return ''
  if (typeof content === 'string') return content.trim()
  return content
    .map((p) => (p.type === 'text' && p.text ? p.text : ''))
    .join('')
    .trim()
}

function formatCitations(
  annotations: Array<{ type?: string; url_citation?: { title?: string; url?: string } }> | undefined,
): string {
  if (!annotations?.length) return ''

  const lines: string[] = []
  for (const [i, a] of annotations.entries()) {
    if (a.type !== 'url_citation' || !a.url_citation) continue
    const { title, url } = a.url_citation
    lines.push(`${i + 1}. ${title ?? url ?? '来源'} — ${url ?? ''}`)
  }
  return lines.join('\n')
}

async function fetchWithTimeout(url: string, init: RequestInit): Promise<Response> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), SEARCH_TIMEOUT_MS)
  try {
    return await fetch(url, { ...init, signal: controller.signal })
  } finally {
    clearTimeout(timer)
  }
}
