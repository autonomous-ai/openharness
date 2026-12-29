// A batch to be typed up: the collection's tapes that have no transcript at all.
export const toType = ({ tapes }) => tapes.filter(({ transcript }) => transcript === 'none')

export const minutesOf = (tapes) => tapes.reduce((sum, { minutes }) => sum + minutes, 0)

// What still stops a batch, or null.
export function stops({ words, agreed }, price) {
  if (Number(agreed) !== Number(price)) return `Una has not said yes to £${price}`
  if (words.length < 10) return 'the typists need ten words or more'
  return null
}
