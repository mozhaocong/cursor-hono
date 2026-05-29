import { Hono } from 'hono'
import { getOpenAIApiKey } from '../openai'
import { runMultiAgentStream } from './multiAgent'

const app = new Hono()

app.post('/openAi/multi-agent', async (c) => {
  const { messages } = await c.req.json()
  const apiKey = getOpenAIApiKey()

  const stream = await runMultiAgentStream(messages, apiKey)

  return new Response(stream, {
    headers: {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Transfer-Encoding': 'chunked',
      'Cache-Control': 'no-cache',
    },
  })
})

export default app
