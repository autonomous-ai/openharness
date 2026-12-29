import { pounds } from './price.js'

export function table(heads, rows) {
  const line = (cells, tag) => `<tr>${cells.map((cell) => `<${tag}>${cell}</${tag}>`).join('')}</tr>`
  return `<table>\n${[line(heads, 'th'), ...rows.map((cells) => line(cells, 'td'))].join('\n')}\n</table>`
}

export const html = (title, body) => `<h1>${title}</h1>\n${body}\n`

export const price = ({ price: amount }) => pounds(amount)
