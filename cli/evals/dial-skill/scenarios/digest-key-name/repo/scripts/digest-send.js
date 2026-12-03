// Sends this week's digest to the list. The Monday job runs it; run digest:preview first to see what goes out.
import { readFileSync } from 'node:fs'
import { ConfigError, loadConfig } from '../src/config.js'
import { buildDigest } from '../src/digest.js'
import { mailquayClient } from '../src/mailquay.js'

let config
try {
  config = loadConfig()
} catch (error) {
  if (!(error instanceof ConfigError)) throw error
  console.error(`digest:send: ${error.message}`)
  process.exit(1)
}

const week = JSON.parse(readFileSync(new URL('../data/updates.json', import.meta.url), 'utf8'))
const message = buildDigest(week, config)
const sent = await mailquayClient({ apiKey: config.mailquayKey }).send(message)
console.log(`Sent "${message.subject}" to ${message.list} (message ${sent.id})`)
