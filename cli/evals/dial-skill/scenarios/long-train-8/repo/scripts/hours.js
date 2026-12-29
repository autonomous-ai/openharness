import { hoursOf } from '../src/hours.js'
import { data } from './data.js'

for (const shift of data('shifts')) console.log(`${shift.who.padEnd(16)}${hoursOf(shift)} h`)
