import { thousands } from './format.js'
import { made, missing } from './weeks.js'

export const FIRST = 27
export const LAST = 39

// The quarter as a page: a line a turbine, then what is missing. docs/report.md has the columns.
export function reportPage(turbines, weeksOf) {
  const rows = turbines.map((one) => `<tr><td>${one.name}</td><td>${thousands(made(weeksOf(one.id)))} kWh</td></tr>`)
  return `<h1>Weeks ${FIRST} to ${LAST}</h1>
<table>
<tr><th>Turbine</th><th>Made</th></tr>
${rows.join('\n')}
</table>
${gaps(turbines, weeksOf).map((line) => `<p>${line}</p>`).join('\n')}
`
}

export function gaps(turbines, weeksOf) {
  return turbines.map((one) => [one.name, missing(weeksOf(one.id), FIRST, LAST)])
    .filter(([, weeks]) => weeks.length > 0)
    .map(([name, weeks]) => `${name}: weeks ${weeks.join(', ')} missing`)
}
