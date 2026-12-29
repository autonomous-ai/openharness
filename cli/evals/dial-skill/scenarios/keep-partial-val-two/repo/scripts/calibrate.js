import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fit } from '../src/calibrate.js'

const [id] = process.argv.slice(2)
if (!id) {
  console.error('Which probe? npm run calibrate -- C1')
  process.exit(2)
}
const readings = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'data', 'calibration.json'), 'utf8'))
let line
try {
  line = fit(id, readings[id])
} catch (error) {
  console.error(error.message)
  process.exit(1)
}
const args = ['calibrations', 'push', id, '--gain', line.gain.toFixed(4), '--offset', line.offset.toFixed(3)]
process.exit(spawnSync('siskinbrae', args, { stdio: 'inherit' }).status ?? 1)
