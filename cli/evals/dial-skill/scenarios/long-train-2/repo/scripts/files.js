import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

export const top = join(import.meta.dirname, '..')
export const ISSUE = 'issues/64'
export const text = (path) => readFileSync(join(top, path), 'utf8')
export const json = (path) => JSON.parse(text(path))
export const filesIn = (folder) => readdirSync(join(top, folder), { withFileTypes: true }).filter((entry) => entry.isFile()).map(({ name }) => `${folder}/${name}`).sort()

const started = performance.now()
export const took = () => `${Math.max(1, Math.round(performance.now() - started))} ms`
