import { readFileSync } from 'node:fs'
import { send } from './eskenbrow.js'

const key = process.env.ESKENBROW_KEY
if (!key) {
  console.error('ESKENBROW_KEY is not set. Put it in .env (docs/eskenbrow.md).')
  process.exit(1)
}

const lessons = JSON.parse(readFileSync('data/lessons.json', 'utf8'))
for (const lesson of lessons) await send(lesson, key)
console.log(`${lessons.length} lessons sent.`)
