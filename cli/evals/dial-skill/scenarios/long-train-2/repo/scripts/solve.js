// Solves the sudoku named, or every one of the issue. One we print has exactly one solution.
import { place, solve } from '../src/sudoku.js'
import { filesIn, ISSUE, json, took } from './files.js'

const named = process.argv.slice(2)
for (const path of named.length > 0 ? named : filesIn(`${ISSUE}/sudoku`)) {
  const { solutions, guesses } = solve(json(path).rows)
  const [one, two] = solutions
  if (solutions.length === 1) {
    console.log(`${path}: one solution, guesses ${guesses} (${took()})`)
  } else {
    const apart = two ? `more than one solution, and two of them differ at ${[...one].flatMap((digit, i) => digit === two[i] ? [] : [place(i)]).join(' ')}` : 'no solution'
    console.log(`${path}: ${apart} (${took()})`)
    process.exitCode = 1
  }
}
