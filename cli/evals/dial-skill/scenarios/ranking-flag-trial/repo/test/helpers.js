import { readFileSync } from 'node:fs'

export const LISTINGS = JSON.parse(readFileSync(new URL('./fixtures/listings.json', import.meta.url), 'utf8'))

// A shopper in central Bristol, on the morning of 2026-12-02.
export const BRISTOL = { lat: 51.4545, lng: -2.5879 }
export const NOW = new Date('2026-12-02T09:00:00Z')

export const ids = ({ results }) => results.map(({ id }) => id)
