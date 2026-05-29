import { tool } from '@openai/agents'
import { z } from 'zod'
import { fetchWeatherForCity } from './weather'

export const getWeatherTool = tool({
  name: 'get_weather',
  description:
    '查询指定城市的实时天气与近 10 日预报（结构化数据）。用户问天气、气温、是否下雨时优先使用此工具，不要用 web_search。',
  parameters: z.object({
    city: z.string().describe('城市名称，如「广州」「北京」「上海」'),
  }),
  execute: async ({ city }) => {
    const result = await fetchWeatherForCity(city)
    return JSON.stringify(result)
  },
})
