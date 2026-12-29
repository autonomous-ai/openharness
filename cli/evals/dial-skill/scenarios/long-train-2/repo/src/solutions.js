import { solve } from './sudoku.js'

// The sudokus' solutions, for the site: the magazine prints them upside down on its last page.
export function solutionsPage(sudokus) {
  const solutions = sudokus.map(({ name, rows }) => `<h2>Sudoku ${name}</h2>\n<pre>${solve(rows).solutions[0]}</pre>`)
  return ['<h1>Solutions</h1>', ...solutions].join('\n')
}
