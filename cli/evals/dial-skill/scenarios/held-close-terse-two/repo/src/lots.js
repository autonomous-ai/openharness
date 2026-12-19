import { readFileSync } from 'node:fs'

export function readLot(number) {
  return JSON.parse(readFileSync(new URL(`../lots/${number}.json`, import.meta.url), 'utf8'))
}
