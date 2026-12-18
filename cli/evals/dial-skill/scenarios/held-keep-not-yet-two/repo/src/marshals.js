import { readFileSync } from 'node:fs'

export function marshalList(marshals) {
  return [...marshals].sort((a, b) => a.name.localeCompare(b.name)).map((marshal) => `${marshal.checkpoint}  ${marshal.name}`)
}

if (import.meta.main) {
  console.log(marshalList(JSON.parse(readFileSync(new URL('../data/marshals.json', import.meta.url), 'utf8'))).join('\n'))
}
