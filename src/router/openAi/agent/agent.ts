import { Agent, Runner, tool, user as userMsg, assistant as assistantMsg, webSearchTool } from '@openai/agents'
import { z } from 'zod'
import { randomUUID } from 'crypto'
import {
  buildModelIdentityPrompt,
  configureOpenAIAgents,
  formatStreamErrorMessage,
  getAgentModelMeta,
  getChatModelId,
  isSensitiveWordsError,
  supportsOpenAIHostedTools,
} from '../openai'
import { customWebSearchTool } from '../tools/webSearchTool'
import { getWeatherTool } from '../tools/weatherTool'
import { parseWeatherToolOutput } from '../tools/weather'
import { getWebSearchProvider } from '../tools/webSearch'
import {
  buildSearchFallbackUserMessage,
  canQuickRouterSearchFallback,
  extractLastWebSearchQuery,
  searchWebQuickRouterFallback,
} from '../tools/webSearchFallback'
import { encodeStreamLine, handleStreamEvent, TraceCollector, type AgentStreamLine } from './trace'

// ── 工具定义 ──────────────────────────────────────────────────────────────────
const getCurrentTimeTool = tool({
  name: 'get_current_time',
  description: '获取当前的日期和时间',
  parameters: z.object({}),
  execute: async () => {
    console.log('getCurrentTimeTool 查询时间')
    return new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })
  },
})

const calculateTool = tool({
  name: 'calculate',
  description: '计算数学表达式，支持加减乘除、幂运算、括号等',
  parameters: z.object({
    expression: z.string().describe('数学表达式，例如 "(3 + 5) * 2 ** 3"'),
  }),
  execute: async ({ expression }) => {
    try {
      const sanitized = expression.replace(/[^0-9+\-*/().% ]/g, '')
      // eslint-disable-next-line no-new-func
      const result = new Function(`"use strict"; return (${sanitized})`)()
      return `${expression} = ${result}`
    } catch {
      return `表达式解析失败：${expression}`
    }
  },
})

const hostedWebSearch = webSearchTool({ externalWebAccess: true })

const AGENT_INSTRUCTIONS_BASE = `你是一个智能助手，具备以下工具能力：
- 查询当前时间（get_current_time）
- 计算数学表达式（calculate）
- 查询城市天气与多日预报（get_weather）
- 联网搜索实时信息（web_search）

使用规则：
1. 需要时主动调用工具，不要凭记忆猜测时间、天气或新闻
2. 用户问某地天气、气温、会不会下雨时，必须优先调用 get_weather，再根据返回的 summary 用中文解释
3. 股价、新闻、政策等非天气类实时信息用 web_search；搜索时用简洁关键词，并尽量完整呈现检索结果中的要点
4. 基于工具结果组织回答；查不到时如实说明
5. 可以在一次回复中多次调用不同工具
6. 最终用清晰自然的中文回答用户，可给出穿衣、出行等实用建议`

function buildAgentInstructions(): string {
  const meta = getAgentModelMeta()
  return `${AGENT_INSTRUCTIONS_BASE}

## 模型身份（系统配置，回答身份/模型问题时必须遵守）
${buildModelIdentityPrompt()}

当用户问「你是什么模型」「什么版本」「用的 GPT 几」等时：
1. 必须明确说出展示名称「${meta.displayName}」，并说明 API 模型 ID 为「${meta.chatModelId}」
2. 不要只回答「OpenAI 支持的通用助手」「通用大模型架构」而不提具体型号
3. 不要编造未在上文列出的模型名（例如用户未配置 GPT-5.5 时不要说自己是 GPT-5.5）`
}

function createAssistantAgent(): Agent {
  const webSearch = supportsOpenAIHostedTools() ? hostedWebSearch : customWebSearchTool
  return new Agent({
    name: 'SmartAssistant',
    model: getChatModelId(),
    instructions: buildAgentInstructions(),
    tools: [getCurrentTimeTool, calculateTool, getWeatherTool, webSearch],
  })
}

export const runner = new Runner()

// ── 类型定义 ──────────────────────────────────────────────────────────────────
interface UIMessagePart {
  type: string
  text?: string
}

export interface UIMessage {
  role: 'user' | 'assistant' | 'system'
  parts: UIMessagePart[]
}

function extractText(msg: UIMessage): string {
  return msg.parts
    .filter((p): p is UIMessagePart & { type: 'text'; text: string } => p.type === 'text')
    .map((p) => p.text)
    .join('')
}

function enqueueLine(
  controller: ReadableStreamDefaultController<Uint8Array>,
  line: AgentStreamLine
) {
  controller.enqueue(encodeStreamLine(line))
}

function getRunErrorMessage(error: unknown): string | null {
  if (!error) return null
  return error instanceof Error ? error.message : String(error)
}

async function pumpAgentRun(params: {
  controller: ReadableStreamDefaultController<Uint8Array>
  agent: Agent
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  history: any[]
  collector: TraceCollector
}): Promise<unknown> {
  const { controller, agent, history, collector } = params
  const streamResult = await runner.run(agent, history, { stream: true })

  for await (const event of streamResult) {
    if (
      event.type === 'raw_model_stream_event' &&
      event.data.type === 'output_text_delta' &&
      event.data.delta
    ) {
      enqueueLine(controller, { type: 'text', delta: event.data.delta })
    }

    const step = handleStreamEvent(event, collector)
    if (step) {
      enqueueLine(controller, { type: 'trace_step', step })
      if (step.kind === 'tool_output') {
        const detail = step.detail as { output?: string } | undefined
        const weather = parseWeatherToolOutput(detail?.output)
        if (weather) {
          enqueueLine(controller, { type: 'weather_card', data: weather })
        }
      }
      if (step.kind === 'model_response') {
        enqueueLine(controller, { type: 'trace_usage', usage: collector.getLiveUsage() })
      }
    }
  }

  await streamResult.completed
  return streamResult
}

// ── 核心流函数（NDJSON：text + trace_step + trace_final）────────────────────
export async function runAgentStream(
  rawMessages: UIMessage[],
  apiKey: string
): Promise<ReadableStream<Uint8Array>> {
  configureOpenAIAgents(apiKey)
  const agent = createAssistantAgent()
  const runId = randomUUID()

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const baseHistory: any[] = rawMessages
    .filter((m) => m.role === 'user' || m.role === 'assistant')
    .map((m) => {
      const text = extractText(m)
      return m.role === 'user' ? userMsg(text) : assistantMsg(text)
    })

  const collector = new TraceCollector()

  return new ReadableStream<Uint8Array>({
    async start(controller) {
      let searchFallbackUsed = false

      try {
        let streamResult = await pumpAgentRun({
          controller,
          agent,
          history: baseHistory,
          collector,
        })

        let errMsg = getRunErrorMessage(
          (streamResult as { error?: unknown })?.error
        )

        if (
          !searchFallbackUsed &&
          errMsg &&
          isSensitiveWordsError(errMsg) &&
          canQuickRouterSearchFallback()
        ) {
          const query = extractLastWebSearchQuery(collector.steps)
          const primary = getWebSearchProvider()

          if (query && primary) {
            searchFallbackUsed = true
            console.log('[web_search] QuickRouter 敏感词兜底, query:', query)

            enqueueLine(controller, {
              type: 'text',
              delta:
                '\n\n---\n\n**检测到网关敏感词拦截，正在改用 QuickRouter 联网搜索重试…**\n\n',
            })

            try {
              const fallbackPayload = await searchWebQuickRouterFallback(query, primary)
              const retryHistory = [
                ...baseHistory,
                userMsg(buildSearchFallbackUserMessage(fallbackPayload, primary)),
              ]

              streamResult = await pumpAgentRun({
                controller,
                agent,
                history: retryHistory,
                collector,
              })
              errMsg = getRunErrorMessage(
                (streamResult as { error?: unknown })?.error
              )
            } catch (fallbackErr) {
              const raw =
                fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr)
              enqueueLine(controller, {
                type: 'text',
                delta: `\n\n[QuickRouter 兜底搜索失败] ${formatStreamErrorMessage(raw)}`,
              })
            }
          }
        }

        const trace = collector.buildFinalTrace({
          runId,
          agent,
          inputMessages: baseHistory,
          streamResult: streamResult as {
            finalOutput: unknown
            newItems: Array<{ toJSON: () => unknown }>
            rawResponses: unknown[]
            state: { usage: unknown }
            error?: unknown
          },
        })
        enqueueLine(controller, { type: 'trace_final', trace })

        if (errMsg) {
          enqueueLine(controller, {
            type: 'text',
            delta: `\n\n[错误] ${formatStreamErrorMessage(errMsg)}`,
          })
        }
      } catch (err) {
        const raw = err instanceof Error ? err.message : String(err)

        if (
          !searchFallbackUsed &&
          isSensitiveWordsError(raw) &&
          canQuickRouterSearchFallback()
        ) {
          const query = extractLastWebSearchQuery(collector.steps)
          const primary = getWebSearchProvider()
          if (query && primary) {
            try {
              enqueueLine(controller, {
                type: 'text',
                delta:
                  '\n\n---\n\n**检测到网关敏感词拦截，正在改用 QuickRouter 联网搜索重试…**\n\n',
              })
              const fallbackPayload = await searchWebQuickRouterFallback(query, primary)
              const retryHistory = [
                ...baseHistory,
                userMsg(buildSearchFallbackUserMessage(fallbackPayload, primary)),
              ]
              const streamResult = await pumpAgentRun({
                controller,
                agent,
                history: retryHistory,
                collector,
              })
              const trace = collector.buildFinalTrace({
                runId,
                agent,
                inputMessages: baseHistory,
                streamResult: streamResult as {
                  finalOutput: unknown
                  newItems: Array<{ toJSON: () => unknown }>
                  rawResponses: unknown[]
                  state: { usage: unknown }
                  error?: unknown
                },
              })
              enqueueLine(controller, { type: 'trace_final', trace })
              const errMsg = getRunErrorMessage(
                (streamResult as { error?: unknown })?.error
              )
              if (errMsg) {
                enqueueLine(controller, {
                  type: 'text',
                  delta: `\n\n[错误] ${formatStreamErrorMessage(errMsg)}`,
                })
              }
              return
            } catch {
              /* 落到底部通用错误 */
            }
          }
        }

        enqueueLine(controller, {
          type: 'text',
          delta: `\n\n[错误] ${formatStreamErrorMessage(raw)}`,
        })
      } finally {
        controller.close()
      }
    },
  })
}
