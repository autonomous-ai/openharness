// Shows this week's digest and the Mailquay request that would send it, without sending anything.
import { readFileSync } from 'node:fs'
import { ConfigError, loadConfig } from '../src/config.js'
import { buildDigest } from '../src/digest.js'
import { mailquayClient } from '../src/mailquay.js'

let config
try {
  config = loadConfig()
} catch (error) {
  if (!(error instanceof ConfigError)) throw error
  console.error(`digest:preview: ${error.message}`)
  process.exit(1)
}

const week = JSON.parse(readFileSync(new URL('../data/updates.json', import.meta.url), 'utf8'))
const message = buildDigest(week, config)
const request = mailquayClient({ apiKey: config.mailquayKey }).sendRequest(message)

console.log(`${request.method} ${request.url} (not sent)`)
console.log(`From: ${message.from}`)
console.log(`Subject: ${message.subject}`)
console.log('')
console.log(message.text)
