import { Hono } from 'hono'
import {
  addToKnowledgeBase,
  deleteFromKnowledgeBase,
  ensureCollection,
  searchKnowledgeBase,
} from './knowledgeBase'
import { qdrantClient } from '../../qdrant/client'

const app = new Hono()

/** 初始化/确保 collection 存在 */
app.post('/openAi/knowledge/init', async (c) => {
  const { collectionName } = await c.req.json<{ collectionName: string }>()
  if (!collectionName) return c.json({ error: '缺少 collectionName' }, 400)

  await ensureCollection(collectionName)
  return c.json({ success: true, collectionName })
})

/** 向知识库添加文本（自动嵌入+写入 Qdrant） */
app.post('/openAi/knowledge/add', async (c) => {
  const { collectionName, items } = await c.req.json<{
    collectionName: string
    items: Array<{ id?: string; text: string; metadata?: Record<string, unknown> }>
  }>()

  if (!collectionName || !Array.isArray(items) || items.length === 0) {
    return c.json({ error: '缺少 collectionName 或 items' }, 400)
  }

  if (items.length > 50) {
    return c.json({ error: '单次最多添加 50 条' }, 400)
  }

  const result = await addToKnowledgeBase(collectionName, items)
  return c.json(result)
})

/** 语义搜索 */
app.post('/openAi/knowledge/search', async (c) => {
  const {
    collectionName,
    query,
    limit = 5,
    scoreThreshold,
  } = await c.req.json<{
    collectionName: string
    query: string
    limit?: number
    scoreThreshold?: number
  }>()

  if (!collectionName || !query) {
    return c.json({ error: '缺少 collectionName 或 query' }, 400)
  }

  const results = await searchKnowledgeBase(collectionName, query, limit, scoreThreshold)
  return c.json(results)
})

/** 列出知识库中的条目（scroll） */
app.post('/openAi/knowledge/list', async (c) => {
  const { collectionName, limit = 20, offset } = await c.req.json<{
    collectionName: string
    limit?: number
    offset?: string | number
  }>()

  if (!collectionName) return c.json({ error: '缺少 collectionName' }, 400)

  const result = await qdrantClient.scroll(collectionName, {
    limit,
    offset,
    with_payload: true,
    with_vector: false,
  })

  return c.json(result)
})

/** 删除指定 ID 的条目 */
app.post('/openAi/knowledge/delete', async (c) => {
  const { collectionName, ids } = await c.req.json<{
    collectionName: string
    ids: Array<string | number>
  }>()

  if (!collectionName || !Array.isArray(ids) || ids.length === 0) {
    return c.json({ error: '缺少 collectionName 或 ids' }, 400)
  }

  const result = await deleteFromKnowledgeBase(collectionName, ids)
  return c.json(result)
})

export default app
