import { roomsFor } from './rooms.js'

// A lesson, booked into the first room that takes its instrument and is free at its time.
export function book(lessons, { pupil, teacher, instrument, day, time }) {
  const taken = lessons.filter((one) => one.day === day && one.time === time).map((one) => one.room)
  const room = roomsFor(instrument).find((id) => !taken.includes(id))
  if (!room) throw new Error(`No room free for ${instrument} on ${day} at ${time}`)
  return [...lessons, { pupil, teacher, instrument, day, time, room, notes: [] }]
}

export function addNote(lesson, text) {
  if (!text.trim()) throw new Error('A note needs some text')
  return { ...lesson, notes: [...lesson.notes, text.trim()] }
}
