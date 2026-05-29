import { getAgentBaseURL, isUsingGptModels } from '../openai'
import { isQuickRouterWebSearchAvailable, searchWithQuickRouter } from './quickRouterWebSearch'
import {
  getWebSearchProvider,
  getWebSearchProviderLabel,
  type WebSearchProvider,
} from './webSearch'
import { wrapToolTextResult } from './toolResultMeta'

export interface WebSearchCallStep {
  kind: string
  detail?: unknown
}

/** Agent 对话是否走 QuickRouter 网关（敏感词通常在此拦截） */
export function isAgentOnQuickRouterGateway(): boolean {
  return /quickrouter/i.test(getAgentBaseURL() ?? '')
}

/**
 * GPT + 非 QuickRouter 搜索源 + QuickRouter 网关时，可在敏感词拦截后用 QuickRouter 搜索兜底。
 * WEB_SEARCH_QUICKROUTER_FALLBACK=0 可关闭。
 */
export function canQuickRouterSearchFallback(): boolean {
  if (process.env.WEB_SEARCH_QUICKROUTER_FALLBACK?.trim() === '0') return false
  if (!isUsingGptModels()) return false
  if (!isAgentOnQuickRouterGateway()) return false
  if (!isQuickRouterWebSearchAvailable()) return false
  const primary = getWebSearchProvider()
  return !!primary && primary !== 'quickrouter'
}

export function extractLastWebSearchQuery(steps: WebSearchCallStep[]): string | null {
  for (let i = steps.length - 1; i >= 0; i--) {
    const step = steps[i]
    if (step.kind !== 'tool_call') continue
    const detail = step.detail as { rawItem?: { name?: string; arguments?: string } }
    if (detail?.rawItem?.name !== 'web_search') continue
    try {
      const args = JSON.parse(detail.rawItem.arguments ?? '{}') as { query?: string }
      if (args.query?.trim()) return args.query.trim()
    } catch {
      /* ignore */
    }
  }
  return null
}

export async function searchWebQuickRouterFallback(
  query: string,
  primaryProvider: WebSearchProvider
): Promise<string> {
  const content = await searchWithQuickRouter(query)
  return wrapToolTextResult(
    {
      provider: 'quickrouter',
      label: `${getWebSearchProviderLabel('quickrouter')}（${getWebSearchProviderLabel(primaryProvider)} 敏感词兜底）`,
      searchFallback: true,
      primarySearchProvider: primaryProvider,
    },
    content
  )
}

export function buildSearchFallbackUserMessage(
  fallbackToolJson: string,
  primaryProvider: WebSearchProvider
): string {
  let body = fallbackToolJson
  try {
    const parsed = JSON.parse(fallbackToolJson) as { content?: string }
    if (typeof parsed.content === 'string') body = parsed.content
  } catch {
    /* 使用原始字符串 */
  }

  return [
    '【系统 · 联网搜索兜底】',
    `先前使用 ${getWebSearchProviderLabel(primaryProvider)} 的检索结果在生成回复时被 QuickRouter 网关敏感词拦截。`,
    '已自动改用 QuickRouter 内置联网搜索。请**仅根据**以下检索内容回答用户**最新**问题，**不要**再次调用 web_search：',
    '',
    body,
  ].join('\n')
}
