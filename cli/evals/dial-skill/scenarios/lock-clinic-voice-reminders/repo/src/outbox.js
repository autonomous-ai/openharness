import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** Queues one text for the desk's SMS modem, which sends each `*.sms` file it finds and moves it to `sent/`. Named by
 *  the reminder's id, so an hour that runs twice queues it once. */
export function queueSms(dir, { id, phone, text }) {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, `${id}.sms`), `${phone}\n${text}\n`)
}
