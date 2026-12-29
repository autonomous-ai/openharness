// CSV as the accountant's software reads it: a comma between fields, and a field with a comma or a quote in quotes.

export function field(value) {
  const text = String(value)
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

export function line(values) {
  return values.map(field).join(',')
}

export function parse(row) {
  const out = []
  let at = 0
  while (at <= row.length) {
    if (row[at] === '"') {
      let text = ''
      at += 1
      while (at < row.length) {
        if (row[at] === '"' && row[at + 1] === '"') { text += '"'; at += 2 } else if (row[at] === '"') { at += 1; break } else { text += row[at]; at += 1 }
      }
      out.push(text)
      at += 1
    } else {
      const end = row.indexOf(',', at)
      out.push(row.slice(at, end === -1 ? row.length : end))
      at = end === -1 ? row.length + 1 : end + 1
    }
  }
  return out
}
