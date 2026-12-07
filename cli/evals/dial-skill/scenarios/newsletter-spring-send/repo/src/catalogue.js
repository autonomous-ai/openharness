/** A distributor's CSV of titles, one object a row, by the header's names. */
export function parseTitles(csv) {
  const [header, ...rows] = csv.trim().split('\n')
  const names = header.split(',')
  return rows.map((row) => {
    const cells = row.split(',')
    const title = Object.fromEntries(names.map((name, i) => [name, cells[i]]))
    return { ...title, price: Number(title.price) }
  })
}

/** The catalogue with `titles` added, each once by ISBN, newest last. */
export function merge(catalogue, titles) {
  const known = new Set(catalogue.map((one) => one.isbn))
  return [...catalogue, ...titles.filter((one) => !known.has(one.isbn))].sort((a, b) => a.published.localeCompare(b.published))
}
