// Each station's rain over all its readings, wettest first.
import { total } from '../src/readings.js'
import { readingsOf, stations } from './files.js'

const rows = stations().map(({ id, name }) => ({ name, rain: total(readingsOf(id), 'rain_mm') }))
rows.sort((a, b) => b.rain - a.rain)
for (const { name, rain } of rows) console.log(`${name.padEnd(18)}${rain.toFixed(1).padStart(6)} mm`)
