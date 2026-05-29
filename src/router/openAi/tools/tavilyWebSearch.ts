import { tavily, type TavilyClient } from '@tavily/core'
import { applyTavilyFilter } from './tavilyFilter'
import { wrapTavilyToolResult } from './toolResultMeta'

let cachedClient: TavilyClient | null = null
let cachedApiKey: string | undefined

/** 是否已配置 Tavily API Key */
export function isTavilyWebSearchAvailable(): boolean {
  return !!process.env.TAVILY_API_KEY?.trim()
}

function getTavilyClient(): TavilyClient {
  const apiKey = process.env.TAVILY_API_KEY?.trim()
  if (!apiKey) {
    throw new Error('缺少 TAVILY_API_KEY')
  }
  if (!cachedClient || cachedApiKey !== apiKey) {
    cachedClient = tavily({ apiKey })
    cachedApiKey = apiKey
  }
  return cachedClient
}

function getSearchOptions() {
  const depth = process.env.TAVILY_SEARCH_DEPTH?.trim() || 'advanced'
  const maxResults = Number(process.env.TAVILY_MAX_RESULTS?.trim() || '5')

  return {
    searchDepth: (depth === 'basic' ? 'basic' : 'advanced') as 'basic' | 'advanced',
    maxResults: Number.isFinite(maxResults) ? maxResults : 5,
    includeAnswer: true as const,
    timeout: 30,
  }
}

/**
 * Tavily Search（官方 @tavily/core SDK）+ 过滤层
 * @see https://docs.tavily.com/
 */
export async function searchWithTavily(query: string): Promise<string> {
  const client = getTavilyClient()
  const data = await client.search(query, getSearchOptions())

  const items = data.results.map((r) => ({
    title: r.title,
    content: r.content,
    url: r.url,
  }))

  const { text, report } = applyTavilyFilter({
    answer: data.answer,
    items,
  })

  return wrapTavilyToolResult(text, report)
}
