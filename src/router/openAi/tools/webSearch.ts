/**
 * 联网搜索入口：按已接入的第三方提供商分发，新增提供商时扩展 WebSearchProvider 与 switch。
 */

import {
  isQuickRouterWebSearchAvailable,
  searchWithQuickRouter,
} from './quickRouterWebSearch'
import { isTavilyWebSearchAvailable, searchWithTavily } from './tavilyWebSearch'
import { WEB_SEARCH_PROVIDER_LABELS, wrapToolTextResult } from './toolResultMeta'

/** 已支持的联网搜索提供商 */
export type WebSearchProvider = 'quickrouter' | 'tavily'

const PROVIDERS: WebSearchProvider[] = ['quickrouter', 'tavily']

function resolvePreferredProvider(): WebSearchProvider | undefined {
  const env = process.env.WEB_SEARCH_PROVIDER?.trim().toLowerCase()
  if (PROVIDERS.includes(env as WebSearchProvider)) return env as WebSearchProvider
  return undefined
}

function isProviderAvailable(provider: WebSearchProvider): boolean {
  switch (provider) {
    case 'quickrouter':
      return isQuickRouterWebSearchAvailable()
    case 'tavily':
      return isTavilyWebSearchAvailable()
  }
}

/**
 * 解析联网搜索提供商（各类查询均相同，不按类型改路由）。
 * 1. WEB_SEARCH_PROVIDER 显式指定 → 使用该提供商（需已配置 Key/Base URL）
 * 2. 未指定 → quickrouter → tavily
 */
export function getWebSearchProvider(): WebSearchProvider | null {
  const preferred = resolvePreferredProvider()
  if (preferred) {
    return isProviderAvailable(preferred) ? preferred : null
  }

  if (isQuickRouterWebSearchAvailable()) return 'quickrouter'
  if (isTavilyWebSearchAvailable()) return 'tavily'
  return null
}

export function getWebSearchProviderLabel(provider: WebSearchProvider): string {
  return WEB_SEARCH_PROVIDER_LABELS[provider] ?? provider
}

export async function searchWeb(query: string): Promise<string> {
  const q = query.trim()
  if (!q) return '搜索关键词不能为空'

  const provider = getWebSearchProvider()
  switch (provider) {
    case 'quickrouter': {
      const content = await searchWithQuickRouter(q)
      return wrapToolTextResult(
        { provider, label: getWebSearchProviderLabel(provider) },
        content
      )
    }
    case 'tavily':
      return searchWithTavily(q)
    default:
      throw new Error(
        '未配置联网搜索：请配置 QuickRouter / Tavily（TAVILY_API_KEY），' +
          '并通过 WEB_SEARCH_PROVIDER 指定 quickrouter 或 tavily。',
      )
  }
}
