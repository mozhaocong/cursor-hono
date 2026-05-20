import { Hono } from 'hono'

const app = new Hono()
app.all('/openAi/test', async (c) => {
  return c.json({ a: 'test  ss' })
})
export default app
