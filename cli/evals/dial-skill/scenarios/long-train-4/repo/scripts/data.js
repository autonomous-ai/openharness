import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

export const top = join(import.meta.dirname, '..')
export const read = (path) => readFileSync(join(top, path), 'utf8')
export const data = (name) => JSON.parse(read(`data/${name}.json`))

export function write(path, text) {
  mkdirSync(dirname(join(top, path)), { recursive: true })
  writeFileSync(join(top, path), text)
}

const started = performance.now()
export const took = () => `${Math.max(1, Math.round(performance.now() - started))} ms`
