import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { almanac } from '../src/almanac.js'
import { mapList } from '../src/map.js'
import { stationPage } from '../src/pages.js'
import { readingsOf, stations, took, top } from './files.js'

const all = stations()
const write = (name, page) => {
  writeFileSync(join(top, 'build', name), page)
  return Buffer.byteLength(page)
}

mkdirSync(join(top, 'build', 'stations'), { recursive: true })
const pages = all.reduce((sum, station) => sum + write(`stations/${station.id}.html`, stationPage(station, readingsOf(station.id))), 0)
console.log(`build/stations/      ${pages} bytes`)
console.log(`build/almanac.html   ${write('almanac.html', almanac(all, readingsOf))} bytes`)
console.log(`build/map.html       ${write('map.html', mapList(all))} bytes`)
console.log(`Built in ${took()}`)
