/**
 * 知识库测试数据写入脚本
 * 运行方式：node scripts/seed-knowledge.mjs
 * 确保 hono 服务（3015）和 Qdrant（6333）已启动
 */

const BASE = 'http://localhost:3015'
const COLLECTION = 'demo_knowledge'

const testData = [
  /* ── AI / 机器学习 ── */
  {
    text: 'GPT（Generative Pre-trained Transformer）是 OpenAI 开发的大型语言模型，通过海量文本预训练后，能够完成写作、问答、代码生成等多种自然语言任务。',
    metadata: { category: 'AI', tags: ['GPT', 'OpenAI', 'LLM'] },
  },
  {
    text: 'Embedding（嵌入向量）是将文本、图像等非结构化数据映射为高维数值向量的技术，语义相近的内容在向量空间中距离更近，是语义搜索和 RAG 的核心基础。',
    metadata: { category: 'AI', tags: ['Embedding', '向量', '语义搜索'] },
  },
  {
    text: 'RAG（检索增强生成）是一种将向量数据库检索与大语言模型生成结合的架构，先用语义搜索找到相关上下文，再交给 LLM 生成更准确的回答，有效缓解幻觉问题。',
    metadata: { category: 'AI', tags: ['RAG', '检索增强', 'LLM'] },
  },
  {
    text: 'LangChain 是一个流行的 LLM 应用开发框架，提供链式调用、记忆管理、工具集成等能力，支持 Python 和 JavaScript 两种语言。',
    metadata: { category: 'AI', tags: ['LangChain', '框架', 'LLM'] },
  },
  {
    text: '向量数据库（Vector Database）专门用于存储和检索高维向量，支持近似最近邻（ANN）搜索，代表产品有 Qdrant、Pinecone、Weaviate、Milvus 等。',
    metadata: { category: 'AI', tags: ['向量数据库', 'Qdrant', 'ANN'] },
  },

  /* ── 前端技术 ── */
  {
    text: 'React 是 Meta 开发的 JavaScript UI 库，采用虚拟 DOM 和组件化思想，通过 Hooks 实现状态管理与副作用处理，是目前最流行的前端框架之一。',
    metadata: { category: '前端', tags: ['React', 'JavaScript', 'Hooks'] },
  },
  {
    text: 'TypeScript 是 JavaScript 的超集，添加了静态类型系统，能在编译阶段捕获类型错误，显著提升大型项目的可维护性和开发体验。',
    metadata: { category: '前端', tags: ['TypeScript', '类型系统', 'JavaScript'] },
  },
  {
    text: 'Vite 是新一代前端构建工具，基于原生 ESM 实现极速冷启动，利用 esbuild 预构建依赖，热更新速度比 Webpack 快数十倍。',
    metadata: { category: '前端', tags: ['Vite', '构建工具', 'ESM'] },
  },

  /* ── 后端技术 ── */
  {
    text: 'Hono 是一款轻量级、超快速的 Web 框架，支持 Cloudflare Workers、Deno、Bun、Node.js 等多种运行时，API 设计简洁，中间件生态完善。',
    metadata: { category: '后端', tags: ['Hono', 'Node.js', 'Web框架'] },
  },
  {
    text: 'Node.js 基于 V8 引擎的非阻塞 I/O 模型，适合构建高并发网络应用。npm 是其包管理工具，拥有全球最大的开源软件包生态。',
    metadata: { category: '后端', tags: ['Node.js', 'npm', 'I/O'] },
  },

  /* ── 数据库 ── */
  {
    text: 'Qdrant 是用 Rust 编写的高性能向量数据库，支持余弦、点积、欧氏距离等多种相似度度量，提供 REST 和 gRPC 接口，支持过滤条件的向量搜索。',
    metadata: { category: '数据库', tags: ['Qdrant', 'Rust', '向量搜索'] },
  },
  {
    text: 'PostgreSQL 是功能强大的开源关系型数据库，支持 JSON、全文搜索、地理数据等扩展，pgvector 插件让它也能存储和检索向量数据。',
    metadata: { category: '数据库', tags: ['PostgreSQL', 'pgvector', '关系型'] },
  },
  {
    text: 'Redis 是基于内存的键值数据库，支持字符串、哈希、列表、集合、有序集合等多种数据结构，常用于缓存、会话管理、消息队列等场景。',
    metadata: { category: '数据库', tags: ['Redis', '缓存', '内存数据库'] },
  },

  /* ── 云计算 ── */
  {
    text: 'Cloudflare Workers 是边缘计算平台，代码运行在全球 300+ 数据中心，冷启动时间小于 1ms，非常适合部署轻量级 API 和中间层服务。',
    metadata: { category: '云计算', tags: ['Cloudflare', '边缘计算', 'Serverless'] },
  },
  {
    text: 'Docker 通过容器化技术将应用及其依赖打包成镜像，实现"一次构建，到处运行"，大幅简化了开发、测试、部署的环境一致性问题。',
    metadata: { category: '云计算', tags: ['Docker', '容器', '镜像'] },
  },
]

async function post(path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!res.ok) {
    const err = await res.text()
    throw new Error(`${path} 失败：${err}`)
  }
  return res.json()
}

async function main() {
  console.log('🚀 开始写入测试数据...\n')

  /* 1. 初始化集合 */
  console.log(`📦 初始化集合 "${COLLECTION}"...`)
  await post('/openAi/knowledge/init', { collectionName: COLLECTION })
  console.log('   ✅ 集合就绪\n')

  /* 2. 分批写入（每批 5 条，避免 token 超限） */
  const batchSize = 5
  let total = 0
  let totalTokens = 0

  for (let i = 0; i < testData.length; i += batchSize) {
    const batch = testData.slice(i, i + batchSize)
    process.stdout.write(`📝 写入第 ${i + 1}–${Math.min(i + batchSize, testData.length)} 条...`)

    const result = await post('/openAi/knowledge/add', {
      collectionName: COLLECTION,
      items: batch,
    })

    total += result.count
    totalTokens += result.usage.total_tokens
    console.log(` ✅ (消耗 ${result.usage.total_tokens} tokens)`)
  }

  console.log(`\n✨ 全部完成！共写入 ${total} 条，累计消耗 ${totalTokens} tokens`)
  console.log(`\n🔍 测试语义搜索示例：`)

  const queries = [
    '怎么做语义搜索？',
    '前端框架推荐',
    '如何存储向量数据',
  ]

  for (const query of queries) {
    console.log(`\n  查询："${query}"`)
    const results = await post('/openAi/knowledge/search', {
      collectionName: COLLECTION,
      query,
      limit: 3,
      scoreThreshold: 0.3,
    })
    results.forEach((r, idx) => {
      console.log(`    #${idx + 1} [${(r.score * 100).toFixed(1)}%] ${r.text.slice(0, 50)}…`)
    })
  }

  console.log('\n🎉 测试数据准备完毕，可以打开前端知识库页面体验了！')
  console.log(`   集合名称：${COLLECTION}`)
}

main().catch((e) => {
  console.error('❌', e.message)
  process.exit(1)
})
