import { Hono } from 'hono'
import chatRoute from './chat/route'
import agentRoute from './agent/route'
import multiAgentRoute from './multiAgent/route'
import langGraphRoute from './langGraph/route'
import imageGraphRoute from './imageGraph/route'
import embeddingRoute from './embedding/route'
import knowledgeBaseRoute from './knowledgeBase/route'
import ragGraphRoute from './ragGraph/route'

const app = new Hono()

app.route('/', chatRoute)
app.route('/', agentRoute)
app.route('/', multiAgentRoute)
app.route('/', langGraphRoute)
app.route('/', imageGraphRoute)
app.route('/', embeddingRoute)
app.route('/', knowledgeBaseRoute)
app.route('/', ragGraphRoute)

export default app
