/** The names of a grid's squares, A1, A2 and so on, column by column. */
export function squares({ columns, rows }) {
  const [first, last] = columns.split('-').map((letter) => letter.charCodeAt(0))
  const names = []
  for (let column = first; column <= last; column++) {
    for (let row = 1; row <= rows; row++) names.push(String.fromCharCode(column) + row)
  }
  return names
}
