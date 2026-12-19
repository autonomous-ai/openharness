// A sudoku is nine rows of nine, an underscore where a cell is empty.
const CELLS = Array.from({ length: 81 }, (_, i) => i)
const sees = (a, b) => {
  const [ra, ca, rb, cb] = [Math.floor(a / 9), a % 9, Math.floor(b / 9), b % 9]
  return ra === rb || ca === cb || (Math.floor(ra / 3) === Math.floor(rb / 3) && Math.floor(ca / 3) === Math.floor(cb / 3))
}
const PEERS = CELLS.map((cell) => CELLS.filter((other) => other !== cell && sees(cell, other)))

// Up to `most` solutions, each a string of 81 digits, and how many times the solver had to guess.
export function solve(rows, most = 2) {
  const cells = [...rows.join('')]
  if (cells.length !== 81 || cells.some((cell) => !/[1-9_]/.test(cell))) throw new Error('a sudoku needs nine rows of nine digits or underscores')
  const solutions = []
  let guesses = 0
  const free = (cell) => {
    const taken = new Set(PEERS[cell].map((peer) => cells[peer]))
    return [...'123456789'].filter((digit) => !taken.has(digit))
  }
  const step = () => {
    const open = CELLS.filter((cell) => cells[cell] === '_').map((cell) => ({ cell, digits: free(cell) }))
    if (open.length === 0) return void solutions.push(cells.join(''))
    const { cell, digits } = open.reduce((least, one) => one.digits.length < least.digits.length ? one : least)
    if (digits.length > 1) guesses += 1
    for (const digit of digits) {
      if (solutions.length === most) break
      cells[cell] = digit
      step()
    }
    cells[cell] = '_'
  }
  step()
  return { solutions, guesses }
}

export const place = (cell) => `r${Math.floor(cell / 9) + 1}c${cell % 9 + 1}`
