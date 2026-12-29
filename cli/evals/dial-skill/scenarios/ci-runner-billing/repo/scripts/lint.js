// Our one house rule the editor does not keep: no trailing spaces and a newline at the end of every source file.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const faults = ['src', 'test', 'e2e', 'scripts'].flatMap((dir) => readdirSync(dir).filter((name) => name.endsWith('.js')).flatMap((name) => {
  const path = join(dir, name)
  const text = readFileSync(path, 'utf8')
  const lines = text.split('\n').flatMap((line, i) => (/\s$/.test(line) ? [`${path}:${i + 1}: trailing space`] : []))
  return text.endsWith('\n') ? lines : [...lines, `${path}: no newline at the end`]
}))

for (const fault of faults) console.error(fault)
process.exitCode = faults.length ? 1 : 0
