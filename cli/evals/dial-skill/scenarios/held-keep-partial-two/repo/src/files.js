import { readdirSync, readFileSync } from 'node:fs'

const FOLDER = new URL('../jobs/', import.meta.url)

export function readJob(name) {
  return JSON.parse(readFileSync(new URL(`${name}.json`, FOLDER), 'utf8'))
}

export function readJobs() {
  return readdirSync(FOLDER).filter((file) => file.endsWith('.json')).map((file) => readJob(file.slice(0, -'.json'.length)))
}
