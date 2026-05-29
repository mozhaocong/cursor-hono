import { Hono } from 'hono'
import { getOpenAIApiKey } from '../openai'
import { runRagGraphStream } from './ragGraph'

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

  return new Response(stream, {
    headers: {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Transfer-Encoding': 'chunked',
      'Cache-Control': 'no-cache',
    },
  })
})

export default app
