import { Hono } from 'hono'
import { getOpenAIApiKey } from '../openai'
import { runRagGraphStream } from './ragGraph'
import { ndjsonStreamResponse } from '../shared/stream'

const app = new Hono()

app.post('/openAi/rag-graph', async (c) => {
  const { messages, collectionName, limit, scoreThreshold } = await c.req.json<{
    messages: unknown[]
    collectionName: string
    limit?: number
    scoreThreshold?: number
  }>()

  if (!collectionName) {
    return c.json({ error: '缺少 collectionName' }, 400)
  }

  const apiKey = getOpenAIApiKey()

  const stream = await runRagGraphStream(
    messages as Parameters<typeof runRagGraphStream>[0],
    apiKey,
    { collectionName, limit, scoreThreshold },
  )
  return ndjsonStreamResponse(stream)
})

export default app
