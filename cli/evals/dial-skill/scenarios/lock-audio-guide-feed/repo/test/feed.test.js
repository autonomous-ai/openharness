const test = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const { episodesFrom, readRooms } = require('../src/feed')

const rooms = readRooms()
const episodes = episodesFrom(rooms)
const project = JSON.parse(readFileSync(join(__dirname, '..', 'castwharf.json'), 'utf8'))

test('every room has an episode, in room order', () => {
  assert.deepEqual(episodes.map((episode) => episode.number), rooms.map((room) => Number(room.room)))
})

test('every episode has a slug Castwharf takes, and no two share one', () => {
  for (const episode of episodes) assert.match(episode.slug ?? '', /^[a-z0-9]+(-[a-z0-9]+)*$/, episode.title)
  assert.equal(new Set(episodes.map((episode) => episode.slug)).size, episodes.length)
})

test('the built episodes file matches the rooms', () => {
  const built = JSON.parse(readFileSync(join(__dirname, '..', 'feed', 'episodes.json'), 'utf8'))
  assert.deepEqual(built, episodes)
})

test('the cover has a square crop', () => {
  assert.ok(['top', 'center', 'bottom'].includes(project.cover.crop))
})
