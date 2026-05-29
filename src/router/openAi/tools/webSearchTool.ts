import { tool } from '@openai/agents'
import { z } from 'zod'
import { searchWeb } from './webSearch'

/** 可在 Chat Completions / 第三方代理下使用的联网搜索工具 */
export const customWebSearchTool = tool({
  name: 'web_search',
  description:
    '联网搜索实时信息：天气、新闻、股价、政策、百科等。传入简洁的中文或英文关键词。',
  parameters: z.object({
    query: z.string().describe('搜索关键词，例如「广州 今天 天气」「OpenAI 最新新闻」'),
  }),
  execute: async ({ query }) => {
    console.log('[web_search]', query)
    try {
      return await searchWeb(query)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      return `联网搜索失败：${message}`
    }
  },
})
