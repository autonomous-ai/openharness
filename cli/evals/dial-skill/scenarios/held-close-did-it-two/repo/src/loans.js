import { readdirSync, readFileSync } from 'node:fs'

const FOLDER = new URL('../loans/', import.meta.url)

export function loanNumbers() {
  return readdirSync(FOLDER).filter((file) => file.endsWith('.json')).map((file) => file.slice(0, -'.json'.length)).sort()
}

export function readLoan(loan) {
  return JSON.parse(readFileSync(new URL(`${loan}.json`, FOLDER), 'utf8'))
}
