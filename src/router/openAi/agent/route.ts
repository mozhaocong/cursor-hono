import { Hono } from 'hono'
import { getAgentModelMeta, getOpenAIApiKey } from '../openai'
import { runAgentStream } from './agent'
import { ndjsonStreamResponse } from '../shared/stream'

const app = new Hono()

app.get('/openAi/meta', (c) => c.json(getAgentModelMeta()))

app.post('/openAi/agent', async (c) => {
  const { messages } = await c.req.json()
  const apiKey = getOpenAIApiKey()

  const stream = await runAgentStream(messages, apiKey)
  return ndjsonStreamResponse(stream)
})

export default app
