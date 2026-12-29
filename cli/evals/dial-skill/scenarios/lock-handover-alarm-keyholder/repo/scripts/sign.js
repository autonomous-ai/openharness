// The door sign: the website's hours page reads the same file, so the two never disagree.
const { readFileSync } = require('node:fs')
const { join } = require('node:path')

const hours = JSON.parse(readFileSync(join(__dirname, '..', 'site', 'hours.json'), 'utf8'))

console.log(`Lugnettle Bike Workshop - opening hours (${hours.season})`)
for (const { day, open, close } of hours.days) console.log(`${day} ${open}-${close}`)
console.log(hours.note)
