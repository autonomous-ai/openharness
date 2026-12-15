// Prints the last night's backup run from ops/backup-log.md.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, runs } from './log.js'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const last = runs(readFileSync(join(ROOT, 'ops', 'backup-log.md'), 'utf8')).at(-1)
if (!last) {
  console.error('ops/backup-log.md has no runs')
  process.exitCode = 1
} else {
  console.log(describe(last))
  if (last.result !== 'ok') process.exitCode = 1
}
