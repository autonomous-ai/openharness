import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/** The rows of the table under a heading of the plan. */
function table(text, heading) {
  const section = text.split(/^## /m).find((part) => part.startsWith(heading))
  if (!section) throw new Error(`the plan has no "${heading}" section`)
  return section.split('\n').filter((line) => line.startsWith('|')).slice(2)
    .map((line) => line.split('|').slice(1, -1).map((cell) => cell.trim()))
}

export function readPlan() {
  const text = readFileSync(join('plan', 'summer-reading-next.md'), 'utf8')
  const dates = Object.fromEntries(table(text, 'Key dates').map(([name, when, status]) => [name, { when, status }]))
  const branches = table(text, 'Launch events').map(([name, address, starts]) => ({ name, address, starts }))
  return { dates, branches }
}
