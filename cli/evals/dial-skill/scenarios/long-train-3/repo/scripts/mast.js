import { appendFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { parseWeeks } from '../src/weeks.js'
import { read, took, top } from './data.js'

const have = new Set(parseWeeks(read('data/mast.csv')).map(({ week }) => week))
let taken = 0
for (const name of readdirSync(join(top, 'inbox/mast')).sort()) {
  const text = read(`inbox/mast/${name}`)
  if (text.split('\n')[0] !== 'week,mean') {
    console.log(`inbox/mast/${name}: the first line is not "week,mean". Not taken in.`)
    process.exit(1)
  }
  for (const { week, mean } of parseWeeks(text)) {
    if (have.has(week)) continue
    have.add(week)
    appendFileSync(join(top, 'data/mast.csv'), `${week},${mean}\n`)
    taken += 1
  }
}
console.log(`${taken === 0 ? 'Nothing new' : `${taken} week${taken === 1 ? '' : 's'} taken in`} from inbox/mast. data/mast.csv has ${have.size} weeks (${took()}).`)
