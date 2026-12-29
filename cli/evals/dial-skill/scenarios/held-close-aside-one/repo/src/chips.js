import { readFileSync } from 'node:fs'

export function chipLines(practices) {
  return practices.map(({ practice, left }) => `${practice}: ${left} left`)
}

if (process.argv[1] === import.meta.filename) {
  const practices = JSON.parse(readFileSync('data/chips.json', 'utf8'))
  console.log(chipLines(practices).join('\n'))
}
