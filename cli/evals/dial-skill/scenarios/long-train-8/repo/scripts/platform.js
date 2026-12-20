import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { data, read, top } from './data.js'

const FILE = 'docs/risk-assessment.md'
const text = read(FILE)
const version = /^Version: (\d+)/m.exec(text)?.[1]
const signed = new RegExp(`^Signed for version ${version}: *\\S`, 'm').test(text)
const [to] = process.argv.slice(2)

if (to === undefined) {
  console.log(`The platform is ${data('site').platform}. ${FILE}, version ${version}: ${signed ? 'signed' : 'not signed'}.`)
} else if (to !== 'open' && to !== 'shut') {
  console.error('Usage: npm run platform -- [open|shut]')
  process.exitCode = 2
} else if (to === 'open' && !signed) {
  console.error(`Still shut: ${FILE} is not signed for version ${version} (docs/safety.md).`)
  process.exitCode = 1
} else {
  writeFileSync(join(top, 'data', 'site.json'), `${JSON.stringify({ ...data('site'), platform: to }, null, 2)}\n`)
  console.log(`The platform is ${to}.`)
}
