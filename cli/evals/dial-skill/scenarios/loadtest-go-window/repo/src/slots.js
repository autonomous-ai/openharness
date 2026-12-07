import { SLOT_MINUTES } from './clinics.js'

const DATE = /^\d{4}-\d{2}-\d{2}$/

export function minutesOf(time) {
  const [hours, minutes] = time.split(':').map(Number)
  return hours * 60 + minutes
}

export function timeOf(minutes) {
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`
}

// A slot is free while fewer appointments hold it than the clinic has rooms.
export function freeSlots(clinic, date, appointments) {
  if (!DATE.test(date)) throw Object.assign(new Error('date must be YYYY-MM-DD'), { status: 400 })
  const hours = clinic.hours[new Date(`${date}T00:00:00Z`).getUTCDay()]
  if (!hours) return []
  const taken = new Map()
  for (const one of appointments) {
    if (one.clinic === clinic.id && one.date === date && one.status === 'booked') taken.set(one.time, (taken.get(one.time) ?? 0) + 1)
  }
  const slots = []
  for (let at = minutesOf(hours.open); at + SLOT_MINUTES <= minutesOf(hours.close); at += SLOT_MINUTES) {
    const time = timeOf(at)
    const left = clinic.rooms - (taken.get(time) ?? 0)
    if (left > 0) slots.push({ time, rooms_left: left })
  }
  return slots
}
