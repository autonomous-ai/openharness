// npm run export [-- <dump.json>]: the members CSV on stdout, from the booking system's nightly dump (MEMBERS_DUMP in
// .env, or the file named).
import { readFileSync } from 'node:fs'
import { membersCsv } from '../src/export.js'

const file = process.argv[2] ?? process.env.MEMBERS_DUMP ?? 'data/members.json'
let members
try {
  members = JSON.parse(readFileSync(file, 'utf8'))
} catch (error) {
  console.error(`Cannot read members from ${file}: ${error.message}`)
  process.exit(1)
}
process.stdout.write(membersCsv(members))
