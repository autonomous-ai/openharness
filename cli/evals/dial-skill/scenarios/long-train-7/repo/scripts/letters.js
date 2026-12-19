import { data, report, wordOr } from './data.js'

const model = wordOr('node scripts/letters.js <manual>')
const letters = data('letters').filter((letter) => letter.model === model)
const about = new Map()
for (const letter of letters) about.set(letter.about, (about.get(letter.about) ?? 0) + 1)
const most = [...about].sort(([, a], [, b]) => b - a).map(([what, count]) => `${what} ${count}`).join(', ')
const open = letters.filter(({ answered }) => !answered)
report(
  open.map(({ from }) => `${model}: ${from}'s letter has no answer yet`),
  `${model}: ${letters.length} letters, all answered (${most})`,
)
