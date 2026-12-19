// The parts whose number or name has the words in it.
export function findParts(parts, words) {
  return parts.filter(({ no, name }) => no.includes(words) || name.includes(words))
}
