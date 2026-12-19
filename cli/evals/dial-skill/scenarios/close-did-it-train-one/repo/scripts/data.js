import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

export const top = join(import.meta.dirname, '..')
export const RACES = ['5k', '10k']

export const data = (name) => JSON.parse(readFileSync(join(top, 'data', `${name}.json`), 'utf8'))
export const routeFile = (race) => join(top, 'data', 'routes', `${race}.json`)
export const hasRoute = (race) => RACES.includes(race) && existsSync(routeFile(race))
