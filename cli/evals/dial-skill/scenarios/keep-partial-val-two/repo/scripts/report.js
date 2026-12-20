import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fit } from '../src/calibrate.js'
import { lineOf, rowsOf } from '../src/report.js'

const data = join(import.meta.dirname, '..', 'data')
const readings = rowsOf(readFileSync(join(data, 'readings.csv'), 'utf8'))
const calibration = JSON.parse(readFileSync(join(data, 'calibration.json'), 'utf8'))
for (const id of [...new Set(readings.map(({ probe }) => probe))]) {
  console.log(lineOf(id, readings.filter(({ probe }) => probe === id), fit(id, calibration[id])))
}
