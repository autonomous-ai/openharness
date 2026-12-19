import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { gaps, reportPage } from '../src/report.js'
import { data, top, weeksOf } from './data.js'

const turbines = data('turbines')
mkdirSync(join(top, 'build'), { recursive: true })
writeFileSync(join(top, 'build', 'report.html'), reportPage(turbines, weeksOf))
for (const line of gaps(turbines, weeksOf)) console.log(line)
console.log('Written to build/report.html')
