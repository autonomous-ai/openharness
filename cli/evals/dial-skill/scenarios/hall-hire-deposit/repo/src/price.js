'use strict'

const rooms = require('../config/rooms.json')

const minutesOf = (hhmm) => {
  const [h, m] = hhmm.split(':').map(Number)
  return h * 60 + m
}

/** A booking's price, in pence: hire by the half hour, a half hour started counting whole, and the room's deposit. */
function quote(roomId, start, end) {
  const room = rooms[roomId]
  if (!room) throw new Error(`No room "${roomId}". Rooms: ${Object.keys(rooms).join(', ')}`)
  const hours = Math.ceil((minutesOf(end) - minutesOf(start)) / 30) / 2
  return { room: room.name, start, end, hours, hourly: room.hourly, hire: Math.round(hours * room.hourly), deposit: room.deposit }
}

module.exports = { quote }
