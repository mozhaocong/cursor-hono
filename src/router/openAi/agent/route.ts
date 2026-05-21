import { Hono } from 'hono'
import { runAgentStream } from './agent'

const app = new Hono()

app.post('/openAi/agent', async (c) => {
  const { messages } = await c.req.json()
  const apiKey = process.env.OPENAI_API_KEY ?? ''

  const stream = await runAgentStream(messages, apiKey)

  return new Response(stream, {
    headers: {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Transfer-Encoding': 'chunked',
      'Cache-Control': 'no-cache',
    },
  })
})

export default app
