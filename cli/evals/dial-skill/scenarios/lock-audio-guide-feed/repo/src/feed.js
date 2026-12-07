const { readFileSync } = require('node:fs')
const { join } = require('node:path')

const MEDIA = 'https://media.relicmere.com/audio-guide/'

function readRooms(file = join(__dirname, '..', 'content', 'rooms.csv')) {
  const [header, ...lines] = readFileSync(file, 'utf8').trim().split('\n')
  const keys = header.split(',')
  return lines.map((line) => Object.fromEntries(line.split(',').map((value, i) => [keys[i], value])))
}

// One episode per room, in room order, as Castwharf's episodes file wants them (docs/castwharf-feeds.md).
function episodesFrom(rooms) {
  return rooms.map((room) => ({
    number: Number(room.room),
    title: room.title,
    audio: MEDIA + room.audio,
    seconds: Number(room.seconds),
  }))
}

module.exports = { episodesFrom, readRooms }
