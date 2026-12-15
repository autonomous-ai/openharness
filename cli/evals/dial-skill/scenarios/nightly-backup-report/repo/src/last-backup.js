// Prints the last night's backup run, as Copywrack's CLI lists it.
import { execFileSync } from 'node:child_process'
import { describe } from './runs.js'

const [last] = JSON.parse(execFileSync('copywrack', ['runs', '--last', '1', '--json'], { encoding: 'utf8' }))
if (!last) {
  console.error('copywrack runs lists no runs')
  process.exitCode = 1
} else {
  console.log(describe(last))
  if (last.result !== 'ok') process.exitCode = 1
}
