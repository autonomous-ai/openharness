import { readFileSync } from 'node:fs'

const company = JSON.parse(readFileSync(new URL('../data/company.json', import.meta.url), 'utf8'))

/** The label a customer sticks on a pole they send back. */
export function returnsLabel(order) {
  return [`RETURN ${order}`, company.name, ...company.returns].join('\n')
}
