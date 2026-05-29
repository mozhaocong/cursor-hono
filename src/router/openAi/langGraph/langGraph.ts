// LangGraph ReAct Agent 实现
// 整体流程：用户消息 → agent节点(LLM决策) → 若需要工具则执行tools节点 → 返回agent节点 → 循环直到LLM不再调用工具 → 结束
// 这种"思考→行动→观察"的循环模式就是 ReAct（Reasoning + Acting）

import { ChatOpenAI } from '@langchain/openai'
// StateSchema + MessagesValue 是新版 LangGraph 推荐的状态定义方式
// MessagesValue 内置了消息追加 reducer，支持按 ID 更新/删除消息
// StateSchema 支持同时混入 Zod 字段，扩展性比旧版 Annotation.Root 更好
import { StateGraph, StateSchema, MessagesValue, END, START } from '@langchain/langgraph'
import { ToolNode } from '@langchain/langgraph/prebuilt'
import { tool } from '@langchain/core/tools'
import { HumanMessage, AIMessage, BaseMessage } from '@langchain/core/messages'
import { z } from 'zod'
import { randomUUID } from 'crypto'
import {
  encodeStreamLine,
  type AgentStreamLine,
  type TokenUsageStats,
  type TraceStep,
} from '../agent/trace'
import { log } from 'console'
import { getOpenAIBaseURL, OPENAI_MODELS } from '../openai'

// ── 工具定义 ──────────────────────────────────────────────────────────────────
// 工具是 LLM 可以主动调用的函数，LLM 会根据用户意图自动决定是否调用、调用哪个

// 计算器工具：接收数学表达式字符串，用 Function 构造器动态执行并返回结果
// 为防止代码注入，先用正则过滤掉非法字符，只保留数字和运算符
const calculateTool = tool(
  async ({ expression }: { expression: string }) => {
    console.log('calculateTool', expression)
    try {
      const sanitized = expression.replace(/[^0-9+\-*/().% ]/g, '')
      // eslint-disable-next-line no-new-func
      const result = new Function(`"use strict"; return (${sanitized})`)()
      return `${expression} = ${result}`
    } catch {
      return `表达式解析失败：${expression}`
    }
  },
  {
    name: 'calculate',
    description: '计算数学表达式，支持加减乘除、幂运算、括号等',
    schema: z.object({
      // schema 告诉 LLM 调用此工具时应该传什么参数
      expression: z.string().describe('数学表达式，例如 "(3 + 5) * 2 ** 3"'),
    }),
  }
)

// 时间工具：无需入参，直接返回当前北京时间字符串
const getCurrentTimeTool = tool(
  async () => {
    console.log('getCurrentTimeTool')
    return new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })
  },
  {
    name: 'get_current_time',
    description: '获取当前的日期和时间',
    schema: z.object({}),
  }
)

// 将所有工具收集到数组，供模型绑定和 ToolNode 使用
const tools = [calculateTool, getCurrentTimeTool]
// ToolNode 是 LangGraph 内置节点，负责根据 LLM 返回的 tool_calls 自动分发并执行对应工具
const toolNode = new ToolNode(tools)

// ── 状态定义（新版 StateSchema + MessagesValue）────────────────────────────────
// 用 StateSchema 定义图的状态结构，每个字段可以是：
//   - MessagesValue     → 内置消息 reducer，自动处理追加/更新/删除
//   - Zod schema        → 普通字段，直接覆盖写入
//   - ReducedValue(...)  → 自定义 reducer 字段
//
// 相比旧版 Annotation.Root({ messages: ... }) 的优势：
//   1. 节点函数可通过 typeof GraphState.Node 直接获得正确的入参/返回类型
//   2. 支持混入任意 Zod schema 字段，无需手写 reducer
//   3. MessagesValue 按消息 ID 去重合并，旧版只是简单 concat
const GraphState = new StateSchema({
  messages: MessagesValue,
  // 如需扩展状态，在此添加 Zod 字段即可，例如：
  // summary: z.string().default(''),
})

// ── 图节点 ────────────────────────────────────────────────────────────────────
// StateGraph 是 LangGraph 的核心，整个 Agent 的运行逻辑被建模成一张有向图
// 节点（Node）= 执行某个操作；边（Edge）= 决定下一步去哪个节点

function buildGraph(apiKey: string) {
  // 创建模型实例并绑定工具
  // bindTools 让 LLM 知道有哪些工具可用，LLM 会在回复中通过 tool_calls 字段声明想调用的工具
  const baseURL = getOpenAIBaseURL()
  const model = new ChatOpenAI({
    model: OPENAI_MODELS.graph,
    streaming: true,
    openAIApiKey: apiKey,
    configuration: {
      apiKey,
      ...(baseURL ? { baseURL } : {}),
    },
  }).bindTools(tools)

  // agent 节点：将当前所有消息历史发给 LLM，得到回复（可能包含 tool_calls）
  // typeof GraphState.State → { messages: BaseMessage[] }，由 StateSchema 自动推断
  async function callAgent(state: typeof GraphState.State) {
    console.log('callAgent', state.messages)
    const response = await model.invoke(state.messages)
    return { messages: [response] }
  }

  // 条件路由函数：检查 LLM 最后一条回复是否包含工具调用
  // 返回 'tools' → 流转到 tools 节点执行工具
  // 返回 END     → 流程结束，直接输出最终回复
  function shouldContinue(state: typeof GraphState.State): string {
    console.log('shouldContinue', state.messages)
    const lastMessage = state.messages.at(-1) as AIMessage
    if (lastMessage.tool_calls && lastMessage.tool_calls.length > 0) {
      return 'tools'
    }
    return END
  }

  console.log('END', END)
  // 构建图结构：
  // START → agent → (有工具调用?) → tools → agent → ... → END
  const workflow = new StateGraph(GraphState) // 传入 StateSchema 实例替代旧版 MessagesAnnotation
    .addNode('agent', callAgent) // 注册 agent 节点
    .addNode('tools', toolNode) // 注册 tools 节点
    .addEdge(START, 'agent') // 入口：从 START 直接进入 agent
    .addConditionalEdges('agent', shouldContinue, ['tools', END]) // agent 执行完后由 shouldContinue 决定去向
    .addEdge('tools', 'agent') // 工具执行完后回到 agent，让 LLM 基于工具结果继续推理

  // compile() 将图编译成可执行的 Runnable
  return workflow.compile()
}

// ── 类型定义 ──────────────────────────────────────────────────────────────────

// 前端传来的消息格式（AI SDK UIMessage 结构）
// parts 数组支持多种内容类型（文本、图片等），这里只用到 text 类型
export interface UIMessage {
  role: 'user' | 'assistant' | 'system'
  parts: { type: string; text?: string }[]
}

// 从 UIMessage 的 parts 数组中提取纯文本内容
function extractText(msg: UIMessage): string {
  return msg.parts
    .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
    .map((p) => p.text)
    .join('')
}

// 将前端 UIMessage 格式转换成 LangChain 的 BaseMessage 格式
// LangGraph 内部使用 HumanMessage / AIMessage 来区分对话角色
// system 消息暂不传入（LangGraph 通过 instructions 设置）
function toBaseMessages(rawMessages: UIMessage[]): BaseMessage[] {
  return rawMessages
    .filter((m) => m.role === 'user' || m.role === 'assistant')
    .map((m) => {
      const text = extractText(m)
      return m.role === 'user' ? new HumanMessage(text) : new AIMessage(text)
    })
}

// 将一条流式消息行编码后写入 ReadableStream controller
function enqueueLine(
  controller: ReadableStreamDefaultController<Uint8Array>,
  line: AgentStreamLine
) {
  controller.enqueue(encodeStreamLine(line))
}

// 初始化空的 token 用量统计对象
function emptyUsage(): TokenUsageStats {
  return {
    requests: 0,
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    cachedTokens: 0,
    reasoningTokens: 0,
    uncachedInputTokens: 0,
    byRequest: [], // 每次 LLM 调用的详细用量，便于多轮工具调用场景下分别统计
  }
}

// ── LangGraph 流函数 ──────────────────────────────────────────────────────────
// 对外暴露的核心函数，接收对话历史和 API Key，返回一个 SSE 风格的 ReadableStream
// 客户端通过读取这个流来实时获取：文字增量、工具调用过程、token 用量、完整 trace 等

export async function runLangGraphStream(
  rawMessages: UIMessage[],
  apiKey: string
): Promise<ReadableStream<Uint8Array>> {
  const graph = buildGraph(apiKey)
  const runId = randomUUID() // 本次运行的唯一 ID，用于 trace 追踪
  const startedAt = new Date().toISOString()
  const runStartedMs = performance.now() // 记录开始时间，用于计算各步骤耗时

  const messages = toBaseMessages(rawMessages)
  const input = { messages }

  const usage = emptyUsage() // 累计 token 用量
  const steps: TraceStep[] = [] // 按顺序记录每一步（模型调用、工具调用、工具返回）
  const rawEvents: unknown[] = [] // 保存原始 LangGraph 事件，最多 200 条，供调试用
  let stepIndex = 0
  const toolStartTimes = new Map<string, number>() // 用 run_id 记录每个工具调用的开始时间，计算耗时
  let finalText = '' // 拼接 LLM 流式输出的完整文本

  return new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        // streamEvents 以异步迭代器方式吐出图运行过程中的所有事件
        // version: 'v2' 是当前推荐的事件格式版本
        const eventStream = graph.streamEvents(input, {
          version: 'v2',
          runId,
        })

        for await (const event of eventStream) {
          if (rawEvents.length < 200) rawEvents.push(event)

          const {
            event: eventName,
            data,
            name,
            run_id,
          } = event as {
            event: string
            data: Record<string, unknown>
            name: string
            run_id: string // 每次 LLM/工具调用都有独立的 run_id，用于关联 start/end 事件
          }

          // ── 文本增量 ──────────────────────────────────────────────────────
          // on_chat_model_stream：LLM 每生成一小段文字就触发一次，实现打字机效果
          if (eventName === 'on_chat_model_stream') {
            const chunk = data.chunk as { content?: string | { type: string; text: string }[] }
            let delta = ''
            // content 可能是字符串（普通模型）或数组（多模态模型的 content blocks）
            if (typeof chunk?.content === 'string') {
              delta = chunk.content
            } else if (Array.isArray(chunk?.content)) {
              for (const part of chunk.content) {
                if (part.type === 'text') delta += part.text
              }
            }
            if (delta) {
              finalText += delta
              enqueueLine(controller, { type: 'text', delta })
            }
          }

          // ── 模型调用结束（获取 usage）───────────────────────────────────
          // on_chat_model_end：每次 LLM 完整回复结束后触发，包含本次调用的 token 用量
          // 多轮工具调用场景下会触发多次，需要累加
          if (eventName === 'on_chat_model_end') {
            const output = data.output as {
              usage_metadata?: {
                input_tokens?: number
                output_tokens?: number
                total_tokens?: number
              }
            }
            const meta = output?.usage_metadata
            if (meta) {
              const inputTokens = meta.input_tokens ?? 0
              const outputTokens = meta.output_tokens ?? 0
              const totalTokens = meta.total_tokens ?? inputTokens + outputTokens
              usage.requests += 1
              usage.inputTokens += inputTokens
              usage.outputTokens += outputTokens
              usage.totalTokens += totalTokens
              usage.byRequest.push({
                index: usage.requests,
                endpoint: 'chat',
                inputTokens,
                outputTokens,
                totalTokens,
                cachedTokens: 0,
                reasoningTokens: 0,
              })

              const modelStep: TraceStep = {
                index: ++stepIndex,
                kind: 'model_response',
                name: 'on_chat_model_end',
                atMs: Math.round(performance.now() - runStartedMs),
                usage: meta,
                detail: { usage: meta },
              }
              steps.push(modelStep)
              // 向客户端实时推送：当前步骤信息 + 最新累计用量
              enqueueLine(controller, { type: 'trace_step', step: modelStep })
              enqueueLine(controller, { type: 'trace_usage', usage: { ...usage } })
            }
          }

          // ── 工具调用开始 ──────────────────────────────────────────────────
          // on_tool_start：tools 节点开始执行某个工具时触发
          // 用 run_id 记录开始时间，与 on_tool_end 配对计算执行耗时
          if (eventName === 'on_tool_start') {
            const toolName = name || 'unknown_tool'
            toolStartTimes.set(run_id, performance.now())

            const step: TraceStep = {
              index: ++stepIndex,
              kind: 'tool_call',
              name: toolName,
              atMs: Math.round(performance.now() - runStartedMs),
              detail: { input: data.input }, // LLM 传给工具的入参
            }
            steps.push(step)
            enqueueLine(controller, { type: 'trace_step', step })
          }

          // ── 工具调用结束 ──────────────────────────────────────────────────
          // on_tool_end：工具执行完成后触发，包含工具的返回值
          if (eventName === 'on_tool_end') {
            const toolName = name || 'unknown_tool'
            const started = toolStartTimes.get(run_id)
            const durationMs = started ? Math.round(performance.now() - started) : undefined

            const step: TraceStep = {
              index: ++stepIndex,
              kind: 'tool_output',
              name: toolName,
              atMs: Math.round(performance.now() - runStartedMs),
              durationMs,
              detail: { output: data.output }, // 工具执行结果，会被追加到消息历史供 LLM 参考
            }
            steps.push(step)
            enqueueLine(controller, { type: 'trace_step', step })
          }
        }

        // ── 构建最终 trace ────────────────────────────────────────────────
        // 图执行完毕后，汇总完整的运行记录推送给客户端，用于前端展示调试面板
        const completedAt = new Date().toISOString()
        const durationMs = Math.round(performance.now() - runStartedMs)

        enqueueLine(controller, {
          type: 'trace_final',
          trace: {
            runId,
            model: OPENAI_MODELS.graph,
            instructions: `你是一个 LangGraph ReAct 智能助手，通过图节点循环执行 agent 和 tools。`,
            toolNames: tools.map((t) => t.name),
            startedAt,
            completedAt,
            durationMs,
            input: {
              messages,
              agent: {
                name: 'LangGraph ReAct Agent',
                model: OPENAI_MODELS.graph,
                instructions: 'ReAct Agent built with LangGraph StateGraph',
                tools: tools.map((t) => t.name),
              },
            },
            output: {
              finalOutput: finalText,
              items: [],
            },
            steps,
            usage,
            rawProvider: {
              responses: [],
              streamEvents: rawEvents, // 保留原始事件，便于排查问题
            },
          },
        })
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        enqueueLine(controller, { type: 'text', delta: `\n\n[错误] ${message}` })
      } finally {
        // 无论成功还是失败，都要关闭流，否则客户端会一直等待
        controller.close()
      }
    },
  })
}
