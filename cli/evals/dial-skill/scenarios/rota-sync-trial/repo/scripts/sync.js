import { readdirSync, readFileSync } from 'node:fs'
import { createAgendrake } from '../src/agendrake.js'
import { parseRota } from '../src/rota.js'
import { syncRota } from '../src/sync.js'

const args = process.argv.slice(2)
const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined)
const month = option('--month') ?? readdirSync('rota').filter((name) => name.endsWith('.csv')).sort().at(-1).slice(0, 7)
const calendar = option('--calendar')
const dryRun = args.includes('--dry-run')

const shifts = parseRota(readFileSync(`rota/${month}.csv`, 'utf8'))
const volunteers = JSON.parse(readFileSync('data/volunteers.json', 'utf8'))
// A dry run prints each request as one JSON line and sends nothing.
const send = dryRun ? async (request) => (console.log(JSON.stringify(request)), { id: 'dry-run' }) : undefined
const sent = await syncRota({ shifts, volunteers, agendrake: createAgendrake({ send }), calendar })
console.error(`${dryRun ? 'Would send' : 'Sent'} ${sent} shifts for ${month}${calendar ? ` to ${calendar}` : ''}.`)
