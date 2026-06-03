# Hono 后端项目规范

> 供 AI Agent 快速理解本项目的架构、约定与扩展方式。  
> 默认端口 **3015**，运行时 **Bun**，框架 **Hono** + `@ht/hono-cli`。

---

## 1. 项目概览

本项目是工具应用的后端 API 服务，核心能力围绕 **OpenAI 兼容网关** 展开：

| 能力域 | 说明 |
|--------|------|
| Agent 对话 | 单 Agent、Multi-Agent 分诊、LangGraph ReAct |
| Chat | 原生 Chat Completions + 工具循环（图片生成/编辑、文件导出） |
| 图片 | gpt-image-2 文生图、提示词优化流水线 |
| RAG | 向量检索 + LLM 生成 |
| 向量库 | Qdrant CRUD、知识库封装、文本 Embedding |

前端 React 应用通过 `http://localhost:3015` 调用本服务。

---

## 2. 技术栈

| 类别 | 技术 |
|------|------|
| 运行时 | Bun |
| Web 框架 | Hono 4.x |
| CLI | `@ht/hono-cli`（自动扫描 `./src/router`） |
| LLM SDK | `openai`、`@openai/agents`、`@langchain/*` |
| 向量库 | `@qdrant/js-client-rest` |
| 搜索 | Tavily / QuickRouter |
| 压缩 | `jszip`（文件夹导出） |

---

## 3. 目录结构

```
hono/
├── package.json
├── .env                          # 环境变量（勿提交 secret）
├── scripts/seed-knowledge.mjs    # 知识库测试数据脚本
└── src/router/
    ├── index.ts                  # 根路由：挂载 test / openAi / qdrant
    ├── test/a.ts
    ├── qdrant/                   # Qdrant REST 封装
    │   ├── index.ts
    │   ├── client.ts             # Qdrant 客户端单例
    │   └── route.ts
    └── openAi/
        ├── index.ts              # 聚合所有 openAi 子路由
        ├── openai.ts             # 配置中心：API Key、模型、客户端工厂
        ├── client.ts             # openai.ts 的 re-export 门面
        ├── shared/               # ★ 跨模块公共层（见第 5 节）
        ├── tools/                # Agent 工具实现（天气、搜索等）
        ├── agent/                # @openai/agents 单 Agent
        ├── multiAgent/           # Multi-Agent handoff
        ├── chat/                 # Chat Completions + 工具循环
        ├── langGraph/            # LangGraph ReAct
        ├── imageGraph/           # 提示词优化 → 生图
        ├── ragGraph/             # RAG 三节点图
        ├── embedding/            # 文本向量化
        └── knowledgeBase/        # 知识库 CRUD
```

### 模块文件约定

每个功能模块遵循 **双文件模式**：

```
<module>/
├── route.ts      # HTTP 路由：解析请求、返回 JSON 或 NDJSON 流
└── <module>.ts   # 业务逻辑：导出 run*Stream() 等
```

---

## 4. 路由一览

| 方法 | 路径 | 模块 | 响应 |
|------|------|------|------|
| GET | `/openAi/meta` | agent | JSON |
| POST | `/openAi/agent` | agent | NDJSON |
| POST | `/openAi/chat` | chat | NDJSON |
| POST | `/openAi/multi-agent` | multiAgent | NDJSON |
| POST | `/openAi/lang-graph` | langGraph | NDJSON |
| POST | `/openAi/image-graph` | imageGraph | NDJSON |
| POST | `/openAi/rag-graph` | ragGraph | NDJSON |
| POST | `/openAi/embedding` | embedding | JSON |
| POST | `/openAi/knowledge/*` | knowledgeBase | JSON |
| GET/POST/DELETE | `/qdrant/collections/*` | qdrant | JSON |

### 典型请求体

```typescript
// 流式对话类
{ messages: UIMessage[] }

// chat（支持附件）
{ messages?: UIMessage[], attachments?: IncomingAttachment[] }

// image-graph
{ messages: UIMessage[], size?: string, quality?: string }

// rag-graph
{ messages: UIMessage[], collectionName: string, limit?: number, scoreThreshold?: number }
```

---

## 5. 公共模块 `shared/`

**核心原则：业务模块只 import `shared/`，禁止业务模块之间互相引用。**

| 文件 | 职责 | 消费者 |
|------|------|--------|
| `protocol.ts` | NDJSON 协议类型、`AgentStreamLine`、`encodeStreamLine` | 全部流式模块 |
| `stream.ts` | `enqueueLine`、`ndjsonStreamResponse`、`startHeartbeat` | 全部流式模块 |
| `uiMessage.ts` | `UIMessage`、`IncomingAttachment`、`extractText` | 全部对话模块 |
| `langchainMessages.ts` | `toBaseMessages()` | langGraph / imageGraph / ragGraph |
| `openaiImages.ts` | `generateImage`、`editImageFromDataUrl` | chat / imageGraph |
| `exportFiles.ts` | `buildFilePayload`、`buildFolderZipPayload` | chat |
| `agentTrace.ts` | `TraceCollector`、`handleStreamEvent` | agent / multiAgent **仅此** |

### 依赖方向

```
tools/ → shared/protocol
业务模块 → shared/* + openai.ts + tools/*
ragGraph / knowledgeBase → ../../qdrant/client（跨顶级模块，仅此例外）
```

---

## 6. NDJSON 流协议

- **Content-Type:** `application/x-ndjson; charset=utf-8`
- **格式:** 每行一个 JSON 对象 + `\n`
- **心跳:** 空行 `\n`（长耗时任务防 Bun 10s 超时，客户端应忽略）

```typescript
type AgentStreamLine =
  | { type: 'text'; delta: string }
  | { type: 'weather_card'; data: WeatherCardPayload }
  | { type: 'image_result'; data: ImageResultPayload }
  | { type: 'file_result'; data: FileResultPayload }
  | { type: 'trace_step'; step: TraceStep }
  | { type: 'trace_usage'; usage: TokenUsageStats }
  | { type: 'trace_final'; trace: AgentRunTrace }
```

### 各模块产出事件

| 事件 | agent | multiAgent | chat | langGraph | imageGraph | ragGraph |
|------|:-----:|:----------:|:----:|:---------:|:----------:|:--------:|
| text | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| weather_card | ✓ | — | — | — | — | — |
| image_result | — | — | ✓ | — | ✓ | — |
| file_result | — | — | ✓ | — | — | — |
| trace_* | ✓ | ✓ | — | ✓ | ✓ | ✓ |

---

## 7. 各模块选型

| 需求场景 | 使用模块 |
|----------|----------|
| 工具调用 + Trace + 天气卡片 | `agent` |
| 多专家分诊 handoff | `multiAgent` |
| 附件上传 + 图片编辑 + 文件/文件夹导出 | `chat` |
| LangGraph ReAct 演示 | `langGraph` |
| 专用图片生成流水线 | `imageGraph` |
| 知识库问答 | `ragGraph` + `knowledgeBase` |
| 纯向量操作 | `qdrant` |

### chat 工具清单

| 工具 | 说明 |
|------|------|
| `generate_image` | 文生图（gpt-image-2） |
| `edit_image` | 图片标注/编辑（需用户上传图片） |
| `export_file` | 导出单个文本文件 |
| `export_folder` | 多文件打包 zip 下载 |

---

## 8. 环境变量

| Key | 用途 |
|-----|------|
| `OPENAI_API_KEY` | API Key |
| `OPENAI_BASE_URL` | 兼容网关（需 `/v1` 结尾） |
| `OPENAI_MODEL_PROVIDER` | `gpt` \| `qwen` |
| `OPENAI_CHAT_MODEL` | 覆盖默认 chat 模型 |
| `OPENAI_AGENT_BASE_URL` / `OPENAI_AGENT_API_KEY` | Agent 专用网关（可选） |
| `WEB_SEARCH_PROVIDER` | `quickrouter` \| `tavily` |
| `TAVILY_API_KEY` | Tavily 搜索 |
| `QDRANT_URL` / `QDRANT_API_KEY` | Qdrant 连接 |

模型预设（代码常量 `MODEL_PRESETS`）：

```
gpt:  chat=gpt-5.4-mini,  graph=gpt-4o-mini,  embedding=text-embedding-3-small
qwen: chat=qwen-plus,     graph=qwen-plus,    embedding=text-embedding-v3
```

---

## 9. 代码规范

### Import

- 使用**相对路径**，无 path alias
- 业务 → `../shared/*`、`../openai`、`../tools/*`
- 仅在 `router/index.ts` 加载 `import 'dotenv/config'`

### 函数签名

```typescript
// 流式入口标准签名
run*Stream(rawMessages: UIMessage[], apiKey: string, options?) → Promise<ReadableStream<Uint8Array>>

// 超过 2 个参数 → 使用 options 对象
generateImage({ apiKey, prompt, size, quality })
editImageFromDataUrl({ apiKey, instruction, imageDataUrl, mimeType, size })
```

### 流式实现模板

```typescript
return new ReadableStream<Uint8Array>({
  async start(controller) {
    const stopHeartbeat = startHeartbeat(controller)  // 长耗时必加
    try {
      // enqueueLine(controller, { type: 'text', delta: '...' })
    } catch (err) {
      enqueueLine(controller, { type: 'text', delta: `\n\n❌ 错误: ${msg}` })
    } finally {
      stopHeartbeat()
      controller.close()
    }
  },
})
```

### HTTP 响应

```typescript
// 流式
return ndjsonStreamResponse(stream)

// JSON 错误
return c.json({ error: '...' }, 400)
```

### 注释风格

- 文件内用 `// ── 模块名 ──` 分隔块
- 中文注释为主
- 不在 obvious 代码上加注释

### 其他

- `package.json` 中 `"type": "commonjs"`
- 新增公共逻辑放 `shared/`，不要复制到其他模块
- 删除未使用的 import 和文件
- 不要创建仅做 re-export 且无消费者的 index 文件

---

## 10. 开发命令

```bash
npm run hono-dev      # 开发（热重载，端口 3015）
npm run hono-debug    # 调试模式（bun --inspect）
npm run qdrant        # 启动 Qdrant Docker
npm run seed          # 写入知识库测试数据
```

---

## 11. 新增功能指南

### 新增 API 端点

1. 在 `openAi/` 下创建 `<feature>/route.ts` + `<feature>/<feature>.ts`
2. 在 `openAi/index.ts` 中 `app.route('/', featureRoute)`
3. 流式响应使用 `ndjsonStreamResponse` + `enqueueLine`
4. 类型从 `shared/protocol.ts` 导入，不要自建重复类型
5. 前端在 `react/src/shared/api.ts` 添加对应 `API.*` 常量

### 新增 chat 工具

1. 在 `chat/chat.ts` 添加 `*_TOOL` 定义
2. 更新 `SYSTEM_PROMPT` 工具选择说明
3. 在 agent 循环的 `tool_calls` 分支添加处理逻辑
4. 若需新流事件类型，先扩展 `shared/protocol.ts` 的 `AgentStreamLine`
5. 同步更新前端 `react/src/shared/agentStream.ts`

### 新增 LangGraph 图

1. 参考 `langGraph/langGraph.ts` 的 `StateGraph` + `MessagesValue` 模式
2. 使用 `toBaseMessages` 转换消息
3. 通过 `graph.streamEvents` 监听事件并 `enqueueLine`

---

## 12. 与前端协作

- 前后端 `AgentStreamLine` / `FileResultPayload` 等类型**各自维护一份**（`hono/shared/protocol.ts` ↔ `react/shared/agentStream.ts`），修改时需同步
- 前端 API 地址统一在 `react/src/shared/api.ts`，后端不提供 CORS 特殊配置（同源或 dev proxy）
- UIMessage 格式：`{ role, parts: [{ type: 'text', text }] }`
