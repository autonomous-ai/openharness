// What stops a booking from being taken in, or null.
const LEVELS = ['beginner', 'steady', 'confident']
const letters = (text) => [...new Set(text)].sort().join('')

export function stops(booking, lessons) {
  const lesson = lessons.find(({ id }) => id === booking.lesson)
  if (!lesson) return `there is no lesson "${booking.lesson}"`
  if (LEVELS.includes(booking.level)) return booking.level === lesson.level ? null : `${booking.lesson} is for ${lesson.level}, not ${booking.level}`
  const near = LEVELS.find((level) => letters(level) === letters(booking.level))
  return `level "${booking.level}" is none of ${LEVELS.join(', ')}${near ? `: ${near}?` : ''}`
}
