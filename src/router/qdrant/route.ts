import { Hono } from 'hono'
import { qdrantClient } from './client'

const app = new Hono()

/* ─── Collections ─── */

app.get('/qdrant/collections', async (c) => {
  const result = await qdrantClient.getCollections()
  return c.json(result.collections)
})

app.post('/qdrant/collections', async (c) => {
  const { name, size, distance } = await c.req.json<{
    name: string
    size: number
    distance: 'Cosine' | 'Euclid' | 'Dot' | 'Manhattan'
  }>()

  if (!name || !size) {
    return c.json({ error: '缺少必填字段 name / size' }, 400)
  }

  await qdrantClient.createCollection(name, {
    vectors: { size, distance: distance ?? 'Cosine' },
  })

  return c.json({ success: true, name })
})

app.get('/qdrant/collections/:name', async (c) => {
  const name = c.req.param('name')
  const info = await qdrantClient.getCollection(name)
  return c.json(info)
})

app.delete('/qdrant/collections/:name', async (c) => {
  const name = c.req.param('name')
  await qdrantClient.deleteCollection(name)
  return c.json({ success: true })
})

/* ─── Points ─── */

app.post('/qdrant/collections/:name/points/upsert', async (c) => {
  const name = c.req.param('name')
  const { points } = await c.req.json<{
    points: Array<{
      id: string | number
      vector: number[]
      payload?: Record<string, unknown>
    }>
  }>()

  await qdrantClient.upsert(name, { points, wait: true })
  return c.json({ success: true, count: points.length })
})

app.post('/qdrant/collections/:name/points/search', async (c) => {
  const name = c.req.param('name')
  const { vector, limit = 10, scoreThreshold, withPayload = true } = await c.req.json<{
    vector: number[]
    limit?: number
    scoreThreshold?: number
    withPayload?: boolean
  }>()

  const results = await qdrantClient.search(name, {
    vector,
    limit,
    score_threshold: scoreThreshold,
    with_payload: withPayload,
    with_vector: false,
  })

  return c.json(results)
})

app.post('/qdrant/collections/:name/points/scroll', async (c) => {
  const name = c.req.param('name')
  const { limit = 20, offset, withPayload = true } = await c.req.json<{
    limit?: number
    offset?: string | number
    withPayload?: boolean
  }>()

  const result = await qdrantClient.scroll(name, {
    limit,
    offset,
    with_payload: withPayload,
    with_vector: false,
  })

  return c.json(result)
})

app.post('/qdrant/collections/:name/points/delete', async (c) => {
  const name = c.req.param('name')
  const { ids } = await c.req.json<{ ids: Array<string | number> }>()

  await qdrantClient.delete(name, { points: ids, wait: true })
  return c.json({ success: true })
})

export default app
