import { Annotation, StateGraph, START, END } from '@langchain/langgraph'
import { ChatOpenAI } from '@langchain/openai'
import { HumanMessage, AIMessage, SystemMessage, BaseMessage } from '@langchain/core/messages'
import { randomUUID } from 'crypto'
import { createEmbeddings } from '../embedding/embedding'
import { qdrantClient } from '../../qdrant/client'
import { getOpenAIBaseURL, OPENAI_MODELS } from '../openai'
import {
  encodeStreamLine,
  type AgentStreamLine,
  type TokenUsageStats,
  type TraceStep,
} from '../agent/trace'

// ── 类型定义 ──────────────────────────────────────────────────────────────────

export interface RetrievedDoc {
  id: string | number
  score: number
  text: string
  metadata: Record<string, unknown>
}

export interface UIMessage {
  role: 'user' | 'assistant' | 'system'
  parts: { type: string; text?: string }[]
}

export interface RagOptions {
  collectionName: string
  limit?: number
  scoreThreshold?: number
}

// ── LangGraph 状态定义 ────────────────────────────────────────────────────────

const RAGAnnotation = Annotation.Root({
  messages: Annotation<BaseMessage[]>({
    reducer: (a: BaseMessage[], b: BaseMessage[]) => a.concat(b),
    default: () => [],
  }),
  collectionName: Annotation<string>({
    reducer: (_: string, b: string) => b,
    default: () => '',
  }),
  limit: Annotation<number>({
    reducer: (_: number, b: number) => b,
    default: () => 5,
  }),
  scoreThreshold: Annotation<number>({
    reducer: (_: number, b: number) => b,
    default: () => 0.3,
  }),
  query: Annotation<string>({
    reducer: (_: string, b: string) => b,
    default: () => '',
  }),
  retrievedDocs: Annotation<RetrievedDoc[]>({
    reducer: (_: RetrievedDoc[], b: RetrievedDoc[]) => b,
    default: () => [],
  }),
  context: Annotation<string>({
    reducer: (_: string, b: string) => b,
    default: () => '',
  }),
  embeddingUsage: Annotation<{ prompt_tokens: number; total_tokens: number } | null>({
    reducer: (_: unknown, b: unknown) => b,
    default: () => null,
  }),
})

// ── 辅助函数 ──────────────────────────────────────────────────────────────────

function extractText(msg: UIMessage): string {
  return msg.parts
    .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
    .map((p) => p.text)
    .join('')
}

function toBaseMessages(msgs: UIMessage[]): BaseMessage[] {
  return msgs
    .filter((m) => m.role === 'user' || m.role === 'assistant')
    .map((m) => {
      const text = extractText(m)
      return m.role === 'user' ? new HumanMessage(text) : new AIMessage(text)
    })
}

function emptyUsage(): TokenUsageStats {
  return {
    requests: 0,
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    cachedTokens: 0,
    reasoningTokens: 0,
    uncachedInputTokens: 0,
    byRequest: [],
  }
}

// ── 图构建 ────────────────────────────────────────────────────────────────────

function buildRagGraph(apiKey: string) {
  const baseURL = getOpenAIBaseURL()
  const model = new ChatOpenAI({
    model: OPENAI_MODELS.graph,
    streaming: true,
    openAIApiKey: apiKey,
    configuration: {
      apiKey,
      ...(baseURL ? { baseURL } : {}),
    },
  })

  /** 节点 1：从最新用户消息中提取查询文本 */
  async function parseQueryNode(state: typeof RAGAnnotation.State) {
    const lastHuman = [...state.messages].reverse().find((m) => m instanceof HumanMessage)
    const query = (lastHuman?.content as string) ?? ''
    return { query }
  }

  /** 节点 2：嵌入查询 + 检索 Qdrant */
  async function qdrantRetrieveNode(state: typeof RAGAnnotation.State) {
    const embResult = await createEmbeddings([state.query])
    const vector = embResult.embeddings[0].embedding

    const results = await qdrantClient.search(state.collectionName, {
      vector,
      limit: state.limit,
      score_threshold: state.scoreThreshold,
      with_payload: true,
      with_vector: false,
    })

    const docs: RetrievedDoc[] = results.map((r) => ({
      id: r.id,
      score: r.score,
      text: (r.payload?.text as string) ?? '',
      metadata: Object.fromEntries(Object.entries(r.payload ?? {}).filter(([k]) => k !== 'text')),
    }))

    const context =
      docs.length > 0
        ? docs
            .map((d, i) => `[来源 ${i + 1}]（相似度 ${(d.score * 100).toFixed(1)}%）\n${d.text}`)
            .join('\n\n')
        : '知识库中未找到相关内容，请根据通用知识回答，并说明来源不足。'

    return {
      retrievedDocs: docs,
      context,
      embeddingUsage: embResult.usage,
    }
  }

  /** 节点 3：基于检索内容生成回答 */
  async function llmGenerateNode(state: typeof RAGAnnotation.State) {
    const systemPrompt = new SystemMessage(
      `你是一个智能知识库问答助手，请基于以下检索到的知识库内容回答用户问题。\n\n` +
        `=== 知识库内容 ===\n${state.context}\n=== 结束 ===\n\n` +
        `回答要求：\n` +
        `1. 优先使用知识库内容，并在适当位置标注"来源 N"\n` +
        `2. 若内容不足以回答，可补充通用知识，但需说明"以下为通用知识"\n` +
        `3. 回答结构清晰，语言简洁`
    )

    const response = await model.invoke([systemPrompt, ...state.messages])
    return { messages: [response] }
  }

  return new StateGraph(RAGAnnotation)
    .addNode('parse_query', parseQueryNode)
    .addNode('qdrant_retrieve', qdrantRetrieveNode)
    .addNode('llm_generate', llmGenerateNode)
    .addEdge(START, 'parse_query')
    .addEdge('parse_query', 'qdrant_retrieve')
    .addEdge('qdrant_retrieve', 'llm_generate')
    .addEdge('llm_generate', END)
    .compile()
}

// ── 主流函数 ──────────────────────────────────────────────────────────────────

export async function runRagGraphStream(
  rawMessages: UIMessage[],
  apiKey: string,
  options: RagOptions
): Promise<ReadableStream<Uint8Array>> {
  const graph = buildRagGraph(apiKey)
  const runId = randomUUID()
  const startedAt = new Date().toISOString()
  const runStartedMs = performance.now()

  const input: typeof RAGAnnotation.State = {
    messages: toBaseMessages(rawMessages),
    collectionName: options.collectionName,
    limit: options.limit ?? 5,
    scoreThreshold: options.scoreThreshold ?? 0.3,
    query: '',
    retrievedDocs: [],
    context: '',
    embeddingUsage: null,
  }

  const usage = emptyUsage()
  const steps: TraceStep[] = []
  let stepIndex = 0
  let finalText = ''

  return new ReadableStream<Uint8Array>({
    async start(controller) {
      const enqueue = (line: AgentStreamLine) => controller.enqueue(encodeStreamLine(line))

      try {
        const eventStream = graph.streamEvents(input, { version: 'v2', runId })

        for await (const event of eventStream) {
          const {
            event: eventName,
            data,
            name,
          } = event as {
            event: string
            data: Record<string, unknown>
            name: string
            run_id: string
          }

          // ── parse_query 节点开始 ──────────────────────────────────────
          if (eventName === 'on_chain_start' && name === 'parse_query') {
            const step: TraceStep = {
              index: ++stepIndex,
              kind: 'tool_call',
              name: 'parse_query',
              atMs: Math.round(performance.now() - runStartedMs),
              detail: { node: 'parse_query', desc: '提取用户查询文本' },
            }
            steps.push(step)
            enqueue({ type: 'trace_step', step })
          }

          // ── parse_query 节点结束 ──────────────────────────────────────
          if (eventName === 'on_chain_end' && name === 'parse_query') {
            const output = data.output as { query?: string }
            const step: TraceStep = {
              index: ++stepIndex,
              kind: 'tool_output',
              name: 'parse_query',
              atMs: Math.round(performance.now() - runStartedMs),
              detail: { query: output?.query ?? '' },
            }
            steps.push(step)
            enqueue({ type: 'trace_step', step })
          }

          // ── qdrant_retrieve 节点开始 ──────────────────────────────────
          if (eventName === 'on_chain_start' && name === 'qdrant_retrieve') {
            const step: TraceStep = {
              index: ++stepIndex,
              kind: 'tool_call',
              name: 'qdrant_retrieve',
              atMs: Math.round(performance.now() - runStartedMs),
              detail: {
                node: 'qdrant_retrieve',
                desc: '嵌入查询向量并检索 Qdrant',
                collectionName: options.collectionName,
                limit: options.limit ?? 5,
              },
            }
            steps.push(step)
            enqueue({ type: 'trace_step', step })
          }

          // ── qdrant_retrieve 节点结束（包含检索结果）──────────────────
          if (eventName === 'on_chain_end' && name === 'qdrant_retrieve') {
            const output = data.output as {
              retrievedDocs?: RetrievedDoc[]
              embeddingUsage?: { prompt_tokens: number; total_tokens: number }
            }

            const docs = output?.retrievedDocs ?? []
            const embUsage = output?.embeddingUsage

            if (embUsage) {
              usage.requests += 1
              usage.inputTokens += embUsage.prompt_tokens
              usage.totalTokens += embUsage.total_tokens
              usage.byRequest.push({
                index: usage.requests,
                endpoint: 'embedding',
                inputTokens: embUsage.prompt_tokens,
                outputTokens: 0,
                totalTokens: embUsage.total_tokens,
                cachedTokens: 0,
                reasoningTokens: 0,
              })
              enqueue({ type: 'trace_usage', usage: { ...usage } })
            }

            const step: TraceStep = {
              index: ++stepIndex,
              kind: 'tool_output',
              name: 'qdrant_retrieve',
              atMs: Math.round(performance.now() - runStartedMs),
              detail: {
                docs,
                count: docs.length,
                embeddingTokens: embUsage?.total_tokens ?? 0,
              },
            }
            steps.push(step)
            enqueue({ type: 'trace_step', step })
          }

          // ── llm_generate 节点开始 ─────────────────────────────────────
          if (eventName === 'on_chain_start' && name === 'llm_generate') {
            const step: TraceStep = {
              index: ++stepIndex,
              kind: 'tool_call',
              name: 'llm_generate',
              atMs: Math.round(performance.now() - runStartedMs),
              detail: { node: 'llm_generate', desc: '基于检索内容生成回答', model: OPENAI_MODELS.graph },
            }
            steps.push(step)
            enqueue({ type: 'trace_step', step })
          }

          // ── 流式文本增量 ──────────────────────────────────────────────
          if (eventName === 'on_chat_model_stream') {
            const chunk = data.chunk as { content?: string | { type: string; text: string }[] }
            let delta = ''
            if (typeof chunk?.content === 'string') {
              delta = chunk.content
            } else if (Array.isArray(chunk?.content)) {
              for (const part of chunk.content) {
                if (part.type === 'text') delta += part.text
              }
            }
            if (delta) {
              finalText += delta
              enqueue({ type: 'text', delta })
            }
          }

          // ── LLM 调用结束（用量统计）──────────────────────────────────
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

              const step: TraceStep = {
                index: ++stepIndex,
                kind: 'model_response',
                name: 'llm_generate',
                atMs: Math.round(performance.now() - runStartedMs),
                usage: meta,
                detail: { usage: meta },
              }
              steps.push(step)
              enqueue({ type: 'trace_step', step })
              enqueue({ type: 'trace_usage', usage: { ...usage } })
            }
          }
        }

        // ── 最终 trace ────────────────────────────────────────────────
        const completedAt = new Date().toISOString()
        const durationMs = Math.round(performance.now() - runStartedMs)

        enqueue({
          type: 'trace_final',
          trace: {
            runId,
            model: OPENAI_MODELS.graph,
            instructions: `RAG Pipeline: parse_query → qdrant_retrieve → llm_generate`,
            toolNames: ['parse_query', 'qdrant_retrieve', 'llm_generate'],
            startedAt,
            completedAt,
            durationMs,
            input: {
              messages: input.messages,
              agent: {
                name: 'RAG Graph',
                model: OPENAI_MODELS.graph,
                instructions: `Embedding + Qdrant + LangGraph`,
                tools: [OPENAI_MODELS.embedding, 'qdrant_search', OPENAI_MODELS.graph],
              },
            },
            output: { finalOutput: finalText, items: [] },
            steps,
            usage,
            rawProvider: { responses: [], streamEvents: [] },
          },
        })
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        enqueue({ type: 'text', delta: `\n\n[错误] ${msg}` })
      } finally {
        controller.close()
      }
    },
  })
}
