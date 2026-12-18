// npm run tonight: tonight's verdict from data/latest.json.
import { readFileSync } from 'node:fs'
import { frontDesk } from '../src/front-desk.js'
import { sky } from '../src/sky.js'

console.log(frontDesk(sky(JSON.parse(readFileSync('data/latest.json', 'utf8')))))
