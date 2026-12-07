import { execFileSync } from 'node:child_process'
import { tableOf } from '../src/table.js'

const sites = JSON.parse(execFileSync('hostcarrow', ['sites', '--json'], { encoding: 'utf8' }))
for (const line of tableOf(sites)) console.log(line)
