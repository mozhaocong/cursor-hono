# AGENTS.md

## Cursor Cloud specific instructions

### 产品概览

本仓库是 **Hono 后端 API**（OpenAI 兼容网关），默认端口 **3015**。前端 React 应用在独立仓库，不在此 repo 内。详细架构见 `PROJECT.md`。

### 私有 npm 包（必读）

`@ht/hono-cli` 与 `@ht/eslint-config-ts` 托管在私有 Nexus（`td-nexus.htwig.com`）。`npm install` / `bun install` 需要项目根目录的 `.npmrc`（已 gitignore）及有效凭据，否则这两个包会 401，导致：

- `npm run hono-dev` 不可用（缺少 `honoCli`）
- ESLint / `tsc` 报错（缺少 `@ht/hono-cli/tsconfig.json` 与 `@ht/ts` 配置）

公共依赖（hono、openai、langchain 等）可正常安装；仅 `@ht/*` 需私有 registry 认证。

### 依赖安装

```bash
npm install   # 或 bun install（需 .npmrc）
```

### 环境变量

复制或创建 `.env`（勿提交），至少设置：

```bash
OPENAI_API_KEY=...          # 启动时 openaiClient 初始化需要（可为占位值，仅测 /test/a、/openAi/meta、/qdrant/*）
QDRANT_URL=http://localhost:6333
```

AI 对话 / RAG / embedding 需真实 `OPENAI_API_KEY`（及可选 `OPENAI_BASE_URL`）。

### 启动服务

| 服务 | 命令 | 端口 |
|------|------|------|
| **Hono API** | `npm run hono-dev`（需 `@ht/hono-cli`） | 3015 |
| **Hono API（无 hono-cli 时的替代）** | 见下方 Bun 一行命令 | 3015 |
| **Qdrant** | `npm run qdrant` | 6333 |

**无 `@ht/hono-cli` 时启动 API（Bun）：**

```bash
bun -e "import app from './src/router/index.ts'; import { serve } from '@hono/node-server'; serve({ fetch: app.fetch, port: 3015 });"
```

热重载调试：`npm run hono-debug`（Bun inspect，同样依赖 `@ht/hono-cli`）。

### Docker / Qdrant

- 首次需启动 Docker 守护进程（Cloud VM 上常需 `sudo dockerd &`）。
- 若 `docker` 报 permission denied，使用 `sudo docker ...` 或将用户加入 `docker` 组后重新登录。
- `npm run qdrant` 会 `docker start qdrant` 或拉取并运行 `qdrant/qdrant` 容器。

### Lint / 类型检查

```bash
ESLINT_USE_FLAT_CONFIG=false npx eslint src   # 需 @ht/eslint-config-ts
npx tsc --noEmit                               # 需 @ht/hono-cli/tsconfig.json
```

仓库内无自动化测试套件（无 Jest/Vitest）。

### 常用验证端点

- `GET /test/a` — 健康检查
- `GET /openAi/meta` — 模型元信息（无需真实 API Key）
- `GET /qdrant/collections` — 需 Qdrant 运行
- `npm run seed` — 写入知识库演示数据（需 Hono + Qdrant + 有效 OpenAI Key）

### 开发命令速查

见 `PROJECT.md` 第 10 节：`hono-dev`、`hono-debug`、`qdrant`、`seed`。
