import { WEATHER_PROVIDER_META } from './toolResultMeta'

/** Open-Meteo 结构化天气数据（供前端天气卡片渲染） */

export interface WeatherDailyEntry {
  date: string
  dayLabel: string
  high: number
  low: number
  condition: string
  icon: string
}

export interface WeatherHourlyEntry {
  time: string
  label: string
  temp: number
}

export interface WeatherCardPayload {
  city: string
  region?: string
  country?: string
  timezone: string
  unit: 'celsius' | 'fahrenheit'
  current: {
    temp: number
    condition: string
    icon: string
    weatherCode: number
  }
  daily: WeatherDailyEntry[]
  hourly: WeatherHourlyEntry[]
}

const WMO: Record<number, { condition: string; icon: string }> = {
  0: { condition: '晴朗', icon: '☀️' },
  1: { condition: '大部晴朗', icon: '🌤️' },
  2: { condition: '局部多云', icon: '⛅' },
  3: { condition: '阴天', icon: '☁️' },
  45: { condition: '雾', icon: '🌫️' },
  48: { condition: '雾凇', icon: '🌫️' },
  51: { condition: '小毛毛雨', icon: '🌦️' },
  53: { condition: '毛毛雨', icon: '🌦️' },
  55: { condition: '大毛毛雨', icon: '🌧️' },
  56: { condition: '冻毛毛雨', icon: '🌧️' },
  57: { condition: '大冻毛毛雨', icon: '🌧️' },
  61: { condition: '小雨', icon: '🌧️' },
  63: { condition: '中雨', icon: '🌧️' },
  65: { condition: '大雨', icon: '🌧️' },
  66: { condition: '冻雨', icon: '🌧️' },
  67: { condition: '大冻雨', icon: '🌧️' },
  71: { condition: '小雪', icon: '🌨️' },
  73: { condition: '中雪', icon: '🌨️' },
  75: { condition: '大雪', icon: '❄️' },
  77: { condition: '雪粒', icon: '❄️' },
  80: { condition: '小阵雨', icon: '🌦️' },
  81: { condition: '阵雨', icon: '🌧️' },
  82: { condition: '大阵雨', icon: '⛈️' },
  85: { condition: '小阵雪', icon: '🌨️' },
  86: { condition: '大阵雪', icon: '❄️' },
  95: { condition: '雷雨', icon: '⛈️' },
  96: { condition: '雷雨伴冰雹', icon: '⛈️' },
  99: { condition: '强雷雨伴冰雹', icon: '⛈️' },
}

function wmo(code: number) {
  return WMO[code] ?? { condition: '未知', icon: '🌡️' }
}

const WEEKDAY = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

function dayLabel(isoDate: string, index: number): string {
  if (index === 0) return '今天'
  if (index === 1) return '明天'
  const d = new Date(`${isoDate}T12:00:00`)
  return WEEKDAY[d.getDay()] ?? isoDate.slice(5)
}

function hourLabel(iso: string): string {
  const d = new Date(iso)
  const h = d.getHours()
  if (h === 0) return '0时'
  if (h === 12) return '中午'
  return `${h}时`
}

interface GeocodeResult {
  results?: Array<{
    name: string
    admin1?: string
    country?: string
    latitude: number
    longitude: number
    timezone: string
  }>
}

interface ForecastResult {
  timezone: string
  current?: {
    time: string
    temperature_2m: number
    weather_code: number
  }
  daily?: {
    time: string[]
    weather_code: number[]
    temperature_2m_max: number[]
    temperature_2m_min: number[]
  }
  hourly?: {
    time: string[]
    temperature_2m: number[]
  }
}

export interface WeatherToolResult {
  _weatherCard: true
  _toolMeta: typeof WEATHER_PROVIDER_META
  summary: string
  card: WeatherCardPayload
}

export async function fetchWeatherForCity(city: string): Promise<WeatherToolResult> {
  const geoRes = await fetch(
    `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city.trim())}&count=1&language=zh`
  )
  if (!geoRes.ok) throw new Error(`地理编码失败 (${geoRes.status})`)
  const geo = (await geoRes.json()) as GeocodeResult
  const place = geo.results?.[0]
  if (!place) throw new Error(`未找到城市「${city}」，请尝试更具体的名称（如「广州市」）`)

  const { latitude, longitude, timezone } = place
  const forecastUrl = new URL('https://api.open-meteo.com/v1/forecast')
  forecastUrl.searchParams.set('latitude', String(latitude))
  forecastUrl.searchParams.set('longitude', String(longitude))
  forecastUrl.searchParams.set(
    'current',
    'temperature_2m,weather_code,is_day'
  )
  forecastUrl.searchParams.set(
    'daily',
    'weather_code,temperature_2m_max,temperature_2m_min'
  )
  forecastUrl.searchParams.set('hourly', 'temperature_2m')
  forecastUrl.searchParams.set('timezone', timezone)
  forecastUrl.searchParams.set('forecast_days', '10')

  const fcRes = await fetch(forecastUrl.toString())
  if (!fcRes.ok) throw new Error(`天气预报获取失败 (${fcRes.status})`)
  const fc = (await fcRes.json()) as ForecastResult

  const currentCode = fc.current?.weather_code ?? 0
  const currentWmo = wmo(currentCode)
  const currentTemp = Math.round(fc.current?.temperature_2m ?? 0)

  const daily: WeatherDailyEntry[] = (fc.daily?.time ?? []).map((date, i) => {
    const code = fc.daily!.weather_code[i]
    const w = wmo(code)
    return {
      date,
      dayLabel: dayLabel(date, i),
      high: Math.round(fc.daily!.temperature_2m_max[i]),
      low: Math.round(fc.daily!.temperature_2m_min[i]),
      condition: w.condition,
      icon: w.icon,
    }
  })

  const now = Date.now()
  const hourly: WeatherHourlyEntry[] = (fc.hourly?.time ?? [])
    .map((time, i) => ({
      time,
      label: hourLabel(time),
      temp: Math.round(fc.hourly!.temperature_2m[i]),
    }))
    .filter((h) => {
      const t = new Date(h.time).getTime()
      return t >= now - 3600_000 && t <= now + 24 * 3600_000
    })
    .slice(0, 24)

  const card: WeatherCardPayload = {
    city: place.name,
    region: place.admin1,
    country: place.country,
    timezone: fc.timezone,
    unit: 'celsius',
    current: {
      temp: currentTemp,
      condition: currentWmo.condition,
      icon: currentWmo.icon,
      weatherCode: currentCode,
    },
    daily,
    hourly,
  }

  const today = daily[0]
  const summary = [
    `${place.name}${place.admin1 ? `（${place.admin1}）` : ''}当前约 ${currentTemp}°C，${currentWmo.condition}。`,
    today
      ? `今日 ${today.low}~${today.high}°C；未来数日：${daily
          .slice(0, 4)
          .map((d) => `${d.dayLabel}${d.low}~${d.high}°C`)
          .join('，')}。`
      : '',
    '数据来自 Open-Meteo 公开气象 API。',
  ]
    .filter(Boolean)
    .join(' ')

  return { _weatherCard: true, _toolMeta: WEATHER_PROVIDER_META, summary, card }
}

export function parseWeatherToolOutput(output: unknown): WeatherCardPayload | null {
  if (output == null) return null
  let raw = typeof output === 'string' ? output : JSON.stringify(output)
  try {
    const parsed = JSON.parse(raw) as WeatherToolResult
    if (parsed?._weatherCard && parsed.card) return parsed.card
  } catch {
    /* 非 JSON */
  }
  return null
}
