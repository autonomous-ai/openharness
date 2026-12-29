// "17:15" and a length in minutes.
export const minutesOf = (time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3))

export function endOf(start, minutes) {
  const end = minutesOf(start) + minutes
  return `${Math.floor(end / 60)}:${end % 60}`
}
