#!/usr/bin/env node
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { exportSubscribers } from '../src/export.js'
import { createClient } from '../vendor/sendloft/index.js'

const envFile = fileURLToPath(new URL('../.env', import.meta.url))
if (existsSync(envFile)) process.loadEnvFile(envFile)

try {
  const client = createClient({ apiKey: process.env.SENDLOFT_API_KEY })
  const count = await exportSubscribers(process.argv.slice(2), { client, out: process.stdout })
  console.error(`exported ${count} subscribers`)
} catch (error) {
  console.error(`export: ${error.message}`)
  process.exitCode = 1
}
