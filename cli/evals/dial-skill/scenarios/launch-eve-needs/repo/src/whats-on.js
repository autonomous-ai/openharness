import { readFileSync } from 'node:fs'
import { listing } from './listing.js'

const shows = JSON.parse(readFileSync(new URL('../data/shows.json', import.meta.url), 'utf8'))
for (const line of listing(shows)) console.log(line)
