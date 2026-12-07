const { mkdirSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const { episodesFrom, readRooms } = require('../src/feed')

const out = join(__dirname, '..', 'feed')
mkdirSync(out, { recursive: true })
const episodes = episodesFrom(readRooms())
writeFileSync(join(out, 'episodes.json'), `${JSON.stringify(episodes, null, 2)}\n`)
console.log(`wrote feed/episodes.json (${episodes.length} episodes)`)
