import { endOf } from '../src/times.js'
import { data } from './data.js'

for (const { id, venue, day, start, minutes, level, instructor } of data('lessons')) {
  console.log(`${id.padEnd(12)}${venue.padEnd(13)}${day} ${start} to ${endOf(start, minutes).padEnd(7)}${level.padEnd(11)}${instructor}`)
}
