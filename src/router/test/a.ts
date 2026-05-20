import { Hono } from 'hono'

const app = new Hono()
app.all('/test/a', async (c) => {
  return c.json({ a: 'test  ss' })
})
export default app
