// Pulls a month's tide table from Tidewren through its CLI and writes data/tides/<month>.json.
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DATA_DIR, tideMonths } from '../src/data.js'
import { tideFaults } from '../src/shapes.js'

function nextMonth(month) {
  const [year, m] = month.split('-').map(Number)
  return m === 12 ? `${year + 1}-01` : `${year}-${String(m + 1).padStart(2, '0')}`
}

const args = process.argv.slice(2)
const at = args.indexOf('--month')
const month = at === -1 ? nextMonth(tideMonths().at(-1)) : args[at + 1]
if (!/^\d{4}-\d{2}$/.test(month ?? '')) {
  console.error('usage: npm run tides:pull -- --month YYYY-MM')
  process.exit(2)
}
const station = process.env.TIDEWREN_STATION ?? 'SKL-04'

let out
try {
  out = execFileSync('tidewren', ['tides', 'get', '--station', station, '--month', month], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })
} catch {
  console.error(`Could not pull ${month} from Tidewren (see above).`)
  process.exit(1)
}
const table = JSON.parse(out)
const faults = tideFaults(table, month)
if (faults.length) {
  console.error(`Tidewren's table for ${month} does not look right: ${faults.join(', ')}`)
  process.exit(1)
}
writeFileSync(join(DATA_DIR, 'tides', `${month}.json`), `${JSON.stringify(table, null, 2)}\n`)
console.log(`Wrote data/tides/${month}.json (${table.days.length} days).`)
