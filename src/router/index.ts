import { Hono } from 'hono'
import 'dotenv/config'
import test from './test/a'
import openAi from './openAi'
import qdrant from './qdrant'

const app = new Hono()
app.route('/', test)
app.route('/', openAi)
app.route('/', qdrant)
export default app
