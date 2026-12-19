import { waitingFor } from '../src/waiting.js'
import { data, lessonAsked } from './data.js'

const { id, places } = lessonAsked()
const waiting = waitingFor(data('waiting'), id)
console.log(`${id}: ${places} places, ${waiting.length} waiting`)
for (const { family, child } of waiting) console.log(`${family}, ${child}`)
