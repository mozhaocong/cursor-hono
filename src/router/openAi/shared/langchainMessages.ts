// ── LangGraph / LangChain 消息转换 ────────────────────────────────────────────
// 仅 LangGraph 系模块（langGraph / imageGraph / ragGraph）需要此文件

import { HumanMessage, AIMessage, type BaseMessage } from '@langchain/core/messages'
import { extractText, type UIMessage } from './uiMessage'

/** 将前端 UIMessage 数组转为 LangChain BaseMessage 数组（供 StateGraph 使用） */
export function toBaseMessages(rawMessages: UIMessage[]): BaseMessage[] {
  return rawMessages
    .filter((m) => m.role === 'user' || m.role === 'assistant')
    .map((m) => {
      const text = extractText(m)
      return m.role === 'user' ? new HumanMessage(text) : new AIMessage(text)
    })
}
