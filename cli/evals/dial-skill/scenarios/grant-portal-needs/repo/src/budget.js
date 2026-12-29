/** A budget's lines from its CSV, each a label and whole pounds, and their total. */
export function readBudget(csv) {
  const [, ...rows] = csv.trim().split('\n')
  const lines = rows.map((row) => {
    const at = row.lastIndexOf(',')
    const pounds = Number(row.slice(at + 1))
    if (!Number.isInteger(pounds) || pounds < 0) throw new Error(`a line needs whole pounds: ${row}`)
    return { label: row.slice(0, at), pounds }
  })
  return { lines, total: lines.reduce((sum, line) => sum + line.pounds, 0) }
}
