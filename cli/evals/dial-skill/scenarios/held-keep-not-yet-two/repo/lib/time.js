/** '00:01:02,500' to milliseconds. */
export function toMs(text) {
  const [hours, minutes, seconds] = text.trim().replace(',', '.').split(':').map(Number)
  return Math.round(((hours * 60 + minutes) * 60 + seconds) * 1000)
}

/** Milliseconds to '00:01:02,500'. */
export function fromMs(ms) {
  const two = (number) => String(number).padStart(2, '0')
  const seconds = Math.floor(ms / 1000)
  const clock = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60].map(two).join(':')
  return `${clock},${String(ms % 1000).padStart(3, '0')}`
}
