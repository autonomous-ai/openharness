import { beltLine } from '../src/belts.js'
import { data } from './data.js'

for (const belt of data('belts')) console.log(beltLine(belt))
