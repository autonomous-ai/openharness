import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseGpx } from '../src/gpx.js'

const track = `<gpx version="1.1"><trk><name>Two stiles</name><trkseg>
<trkpt lat="54.5" lon="-3.1"><ele>120</ele></trkpt>
<trkpt lat="54.501" lon="-3.099"><ele>124.5</ele></trkpt>
</trkseg></trk></gpx>`

test('reads a recorded track', () => {
  assert.deepEqual(parseGpx(track), { name: 'Two stiles', points: [[54.5, -3.1, 120], [54.501, -3.099, 124.5]] })
})

test('refuses a file with no walk in it', () => {
  assert.throws(() => parseGpx('<gpx version="1.1"><wpt lat="54.5" lon="-3.1"/></gpx>'), /no track in this file/)
})
