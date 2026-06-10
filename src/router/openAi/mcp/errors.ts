import { formatStreamErrorMessage } from '../openai'

export interface McpToolContentItem {
  type: string
  text?: string
}

export interface McpToolCallRawResult {
  content?: McpToolContentItem[]
  isError?: boolean
  [key: string]: unknown
}

export function extractMcpToolErrorText(result: McpToolCallRawResult): string | null {
  if (!result.isError) return null

  const textParts = (result.content ?? [])
    .filter((item) => item.type === 'text' && item.text)
    .map((item) => item.text!.trim())
    .filter(Boolean)

  if (textParts.length === 0) return 'MCP 工具执行失败'
  return formatStreamErrorMessage(textParts.join('\n'))
}
