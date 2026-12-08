'use strict'

// npm run timeline: how many photos each decade of the gallery's timeline holds, and which it leaves out.
const { readCatalogue } = require('../src/catalogue')
const { byDecade } = require('../src/timeline')

const { decades, undated } = byDecade(readCatalogue())
for (const [decade, photos] of decades) console.log(`${decade}s  ${photos.length}`)
if (undated.length > 0) {
  const list = undated.map((p) => `${p.id} (${p.date || 'no date'})`).join(', ')
  console.log(`${undated.length} ${undated.length === 1 ? 'photo' : 'photos'} left off the timeline: ${list}`)
}
