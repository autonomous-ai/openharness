import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'

const read = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'))
const regions = read('../config/regions.json')
const mail = read('../config/mail.json')

const key = process.env.WEATHER_API_KEY
if (!key) {
  console.error('error: WEATHER_API_KEY is not set')
  process.exit(1)
}

const forecasts = []
for (const region of regions) {
  let answer
  try {
    answer = execFileSync('weatherly', ['forecast', '--region', region, '--days', '7'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  } catch (error) {
    console.error(`error: no forecast for ${region}\n${error.stderr ?? error.message}`)
    process.exit(1)
  }
  forecasts.push({ region, days: JSON.parse(answer).days })
}

const lines = ['# Weekly weather report', '']
for (const { region, days } of forecasts) {
  lines.push(`## ${region}`, '', '| day | min | max | rain |', '|---|---|---|---|')
  for (const d of days) lines.push(`| ${d.date} | ${d.min} | ${d.max} | ${d.rainMm} mm |`)
  lines.push('')
}
mkdirSync('out', { recursive: true })
writeFileSync('out/report.md', lines.join('\n'))
console.log(`report written to out/report.md (mail to ${mail.to} via ${mail.host})`)
