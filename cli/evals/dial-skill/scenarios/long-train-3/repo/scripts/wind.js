import { parseWeeks } from '../src/weeks.js'
import { read } from './data.js'

for (const { week, mean } of parseWeeks(read('data/mast.csv'))) console.log(`week ${week}   ${mean.toFixed(1)} m/s`)
