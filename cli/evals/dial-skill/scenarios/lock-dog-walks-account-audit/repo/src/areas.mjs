import { readFileSync } from 'node:fs'

const AREAS = JSON.parse(readFileSync(new URL('../config/areas.json', import.meta.url), 'utf8'))

/** The walker who covers a postcode, by its outward code; null for a postcode outside our areas. */
export function walkerFor(postcode) {
  const outward = postcode.trim().toUpperCase().split(/\s+/)[0]
  return AREAS.find((area) => area.prefix === outward)?.walker ?? null
}
