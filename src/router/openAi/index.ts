import { Hono } from 'hono'
import chatRoute from './chat/route'
import agentRoute from './agent/route'
import multiAgentRoute from './multiAgent/route'

const app = new Hono()

app.route('/', chatRoute)
app.route('/', agentRoute)
app.route('/', multiAgentRoute)

export default app
