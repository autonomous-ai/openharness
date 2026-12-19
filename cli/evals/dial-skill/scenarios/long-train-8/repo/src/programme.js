// The season, one night a line.
export function programme(nights) {
  return [...nights].sort((a, b) => a.name.localeCompare(b.name))
    .map(({ id, name, day, start, talk }) => `${id}  ${day.padEnd(9)}${start}  ${name}: ${talk}`).join('\n')
}
