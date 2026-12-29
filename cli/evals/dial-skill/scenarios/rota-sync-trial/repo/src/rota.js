// The office's rota CSV: date,start,end,role,volunteer, one shift a line.
export function parseRota(text) {
  const [header, ...lines] = text.trim().split('\n')
  const columns = header.split(',')
  return lines.filter((line) => line.trim()).map((line) => {
    const cells = line.split(',')
    return Object.fromEntries(columns.map((column, i) => [column, cells[i]?.trim() ?? '']))
  })
}
