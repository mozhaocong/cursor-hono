import { Hono } from 'hono'
import qdrantRoute from './route'

const app = new Hono()
app.route('/', qdrantRoute)

export default app
