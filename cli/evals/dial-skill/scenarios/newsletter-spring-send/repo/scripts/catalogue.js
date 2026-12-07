import { readFileSync, writeFileSync } from 'node:fs'
import { merge, parseTitles } from '../src/catalogue.js'

const file = new URL('../data/catalogue.json', import.meta.url)
const titles = parseTitles(readFileSync(new URL('../data/spring-titles.csv', import.meta.url), 'utf8'))
const catalogue = merge(JSON.parse(readFileSync(file, 'utf8')), titles)
writeFileSync(file, `${JSON.stringify(catalogue, null, 2)}\n`)
for (const one of titles) console.log(`${one.isbn}  ${one.title}, ${one.author}, £${one.price.toFixed(2)}`)
