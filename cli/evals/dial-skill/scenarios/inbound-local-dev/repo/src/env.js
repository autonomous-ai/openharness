import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

/** The settings: .env at the repo's top, under what the environment already sets (the deploy sets the same names). */
export function loadEnv(file = join(ROOT, '.env')) {
  const values = {}
  if (existsSync(file)) {
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      const trimmed = line.trim()
      if (trimmed === '' || trimmed.startsWith('#')) continue
      const at = trimmed.indexOf('=')
      if (at === -1) continue
      values[trimmed.slice(0, at).trim()] = trimmed.slice(at + 1).trim()
    }
  }
  return { ...values, ...process.env }
}
