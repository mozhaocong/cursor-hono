import { Hono } from 'hono'
import 'dotenv/config'
import test from './test/a'
import openAi from './openAi'

const app = new Hono()
app.route('/', test)
app.route('/', openAi)
export default app
