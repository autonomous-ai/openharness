// Run every hour by the front-desk PC: node src/send-due.js --from <YYYY-MM-DDTHH:MM> --to <an hour later>
import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { loadEnv } from './env.js'
import { queueSms } from './outbox.js'
import { dueReminders } from './plan.js'

const { values } = parseArgs({ options: { from: { type: 'string' }, to: { type: 'string' } } })
if (!values.from || !values.to) {
  console.error('Usage: node src/send-due.js --from <YYYY-MM-DDTHH:MM> --to <YYYY-MM-DDTHH:MM>')
  process.exit(1)
}

const env = loadEnv()
const appointments = JSON.parse(readFileSync(env.APPOINTMENTS_FILE ?? 'data/appointments.json', 'utf8'))
const due = dueReminders(appointments, values.from, values.to)
for (const reminder of due) queueSms(env.OUTBOX_DIR ?? 'outbox', reminder)
console.log(`Queued ${due.length} reminder(s) for ${values.from} to ${values.to}.`)
