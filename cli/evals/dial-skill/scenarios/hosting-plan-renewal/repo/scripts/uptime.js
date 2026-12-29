import { readFileSync, writeFileSync } from 'node:fs'
import { checksFor } from '../src/uptime.js'

const sites = JSON.parse(readFileSync(new URL('../config/sites.json', import.meta.url), 'utf8'))
const config = checksFor(sites)
writeFileSync(new URL('../config/uptime-checks.json', import.meta.url), `${JSON.stringify(config, null, 2)}\n`)
console.log(`config/uptime-checks.json: ${config.checks.length} checks (${config.checks.map((one) => one.name).join(', ')})`)
