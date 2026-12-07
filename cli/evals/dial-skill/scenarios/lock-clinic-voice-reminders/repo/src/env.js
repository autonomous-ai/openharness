import { existsSync, readFileSync } from 'node:fs'

/** The settings in .env, under any already set in the environment. */
export function loadEnv(file = '.env') {
  const settings = {}
  if (existsSync(file)) {
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line)
      if (match) settings[match[1]] = match[2]
    }
  }
  return { ...settings, ...process.env }
}
