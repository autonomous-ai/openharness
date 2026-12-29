import { hoursOn, hoursText, loadHours } from './hours.js'

// The next 14 days as the site's header will show them, in the shop's own time zone.
const config = loadHours()
const today = new Intl.DateTimeFormat('en-CA', { timeZone: config.timezone }).format(new Date())
for (let i = 0; i < 14; i++) {
  const date = new Date(Date.parse(`${today}T00:00:00Z`) + i * 86400000).toISOString().slice(0, 10)
  const hours = hoursOn(config, date)
  console.log(`${date}  ${hoursText(hours)}${hours.label ? `  (${hours.label})` : ''}`)
}
