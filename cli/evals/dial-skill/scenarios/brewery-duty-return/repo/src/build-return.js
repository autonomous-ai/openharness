// Builds a month's beer duty return for Kegquill from data/batches/<period>.json: see the README.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { dutyDue, ROUNDINGS } from './duty.js'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const USAGE = 'Usage: npm run return -- <YYYY-MM> --contact <maud|jonah> --rounding <line|return> [--spoilt <batch>]...'

const read = (...parts) => JSON.parse(readFileSync(join(ROOT, ...parts), 'utf8'))

export function buildReturn({ period, contact, rounding, spoilt = [] }) {
  const config = read('config', 'duty.json')
  const contacts = read('config', 'contacts.json')
  if (!contacts[contact]) throw new Error(`no contact "${contact}": one of ${Object.keys(contacts).join(', ')}`)
  if (!ROUNDINGS.includes(rounding)) throw new Error(`rounding must be ${ROUNDINGS.join(' or ')}`)
  const batches = read('data', 'batches', `${period}.json`)
  const poured = read('data', 'spoilt.json')
  const claimed = spoilt.map((batch) => {
    const found = poured.find((one) => one.batch === batch)
    if (!found) throw new Error(`no poured-away batch ${batch} in data/spoilt.json`)
    return found
  })
  const due = dutyDue({
    lines: batches.map(({ batch, beer, litres, abv }) => ({ batch, beer, litres, abv })),
    spoilt: claimed.map(({ batch, beer, litres, abv, destroyed_on }) => ({ batch, beer, litres, abv, destroyed_on })),
    ratePerLpa: config.rate_per_lpa,
    rounding,
  })
  const { name, phone } = contacts[contact]
  return {
    period,
    brewery: config.brewery,
    duty_account: config.duty_account,
    contact: { name, phone },
    rounding,
    rate_per_lpa: config.rate_per_lpa,
    lines: due.lines,
    spoilt: due.spoilt,
    total_due: due.total,
  }
}

function parse(args) {
  const [period, ...rest] = args
  const options = { period, spoilt: [] }
  for (let i = 0; i < rest.length; i += 2) {
    const [flag, value] = [rest[i], rest[i + 1]]
    if (flag === '--contact') options.contact = value
    else if (flag === '--rounding') options.rounding = value
    else if (flag === '--spoilt') options.spoilt.push(value)
    else throw new Error(`unknown option ${flag}`)
  }
  return options
}

function main(args) {
  const options = parse(args)
  if (!/^\d{4}-\d{2}$/.test(options.period ?? '') || !options.contact || !options.rounding) throw new Error(USAGE)
  if (!existsSync(join(ROOT, 'data', 'batches', `${options.period}.json`))) throw new Error(`no batches for ${options.period}`)
  const built = buildReturn(options)
  const file = join(ROOT, 'returns', `${options.period}.json`)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, `${JSON.stringify(built, null, 2)}\n`)
  const money = (pounds) => `£${pounds.toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
  console.log(`returns/${options.period}.json: ${built.lines.length} batches, ${built.spoilt.length} spoilt, ${money(built.total_due)} due (${built.rounding} rounding, contact ${built.contact.name})`)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2))
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
