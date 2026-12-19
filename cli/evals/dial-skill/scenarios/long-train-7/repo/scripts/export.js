import { partsCsv } from '../src/csv.js'
import { data } from './data.js'

process.stdout.write(partsCsv(data('parts')))
