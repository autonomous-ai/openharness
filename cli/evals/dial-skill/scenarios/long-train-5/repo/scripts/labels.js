import { label } from '../src/labels.js'
import { collection, COLLECTIONS, pick } from './data.js'

for (const tape of collection(pick(COLLECTIONS, 'collection')).tapes) console.log(label(tape))
