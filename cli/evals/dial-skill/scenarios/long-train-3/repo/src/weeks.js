// A turbine's weeks, from its file: a line with the names, then a line a week.
export function parseWeeks(text) {
  const [head, ...lines] = text.trim().split('\n')
  const names = head.split(',')
  return lines.map((line) => Object.fromEntries(line.split(',').map((value, i) => [names[i], Number(value)])))
}

const sum = (weeks, name) => weeks.reduce((total, week) => total + week[name], 0)

export const made = (weeks) => sum(weeks, 'kwh')
export const hoursRunning = (weeks) => sum(weeks, 'hours')

// The weeks from `first` to `last` that a turbine has no line for.
export function missing(weeks, first, last) {
  const have = new Set(weeks.map(({ week }) => week))
  return Array.from({ length: last - first + 1 }, (_, i) => first + i).filter((week) => !have.has(week))
}
