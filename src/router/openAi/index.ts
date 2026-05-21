import { Hono } from 'hono'
import chatRoute from './chat/route'
import agentRoute from './agent/route'

const app = new Hono()

app.route('/', chatRoute)
app.route('/', agentRoute)

export default app
