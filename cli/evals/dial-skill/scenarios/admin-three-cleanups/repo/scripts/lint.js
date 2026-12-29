// npm run lint: the house rules the editor does not keep. Every .js file under src/, test/ and scripts/: no trailing
// spaces, a newline at the end, no `var`, relative imports name their .js file, and every imported name is used.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const DIRS = ['src', 'test', 'scripts']
const IMPORT = /^import \{([^}]*)\} from '([^']+)'/gm

function filesIn(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return filesIn(path)
    return entry.name.endsWith('.js') ? [path] : []
  })
}

function faultsOf(path) {
  const text = readFileSync(path, 'utf8')
  const faults = []
  text.split('\n').forEach((line, i) => {
    if (/\s$/.test(line)) faults.push(`${path}:${i + 1}: trailing space`)
    if (/^\s*var\s/.test(line)) faults.push(`${path}:${i + 1}: var (use const or let)`)
  })
  if (!text.endsWith('\n')) faults.push(`${path}: no newline at the end`)
  for (const [statement, names, from] of text.matchAll(IMPORT)) {
    if (from.startsWith('.') && !from.endsWith('.js')) faults.push(`${path}: import from '${from}' names no .js file`)
    const rest = text.replace(statement, '')
    for (const name of names.split(',').map((one) => one.trim().split(/\s+as\s+/).at(-1)).filter(Boolean)) {
      if (!new RegExp(`\\b${name}\\b`).test(rest)) faults.push(`${path}: ${name} is imported and never used`)
    }
  }
  return faults
}

const files = DIRS.flatMap(filesIn)
const faults = files.flatMap(faultsOf)
for (const fault of faults) console.error(fault)
console.log(faults.length ? `lint: ${faults.length} problems in ${files.length} files` : `lint: ${files.length} files, no problems`)
process.exitCode = faults.length ? 1 : 0
