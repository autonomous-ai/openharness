// As much Markdown as our pages use: headings, paragraphs, bold, links and tables.
const inline = (text) => text
  .replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
  .replace(/\[(.+?)\]\((.+?)\)/g, '<a href="$2">$1</a>')

const cells = (line, tag) => `<tr>${line.split('|').slice(1, -1).map((cell) => `<${tag}>${inline(cell.trim())}</${tag}>`).join('')}</tr>`

function block(text) {
  const lines = text.split('\n')
  const heading = /^(#{1,3}) (.+)$/.exec(text)
  if (heading) return `<h${heading[1].length}>${inline(heading[2])}</h${heading[1].length}>`
  if (lines.length > 1 && /^\|[-| :]+\|$/.test(lines[1])) {
    return ['<table>', cells(lines[0], 'th'), ...lines.slice(2).map((line) => cells(line, 'td')), '</table>'].join('\n')
  }
  return `<p>${inline(text.replaceAll('\n', ' '))}</p>`
}

export const html = (markdown) => markdown.trim().split(/\n{2,}/).map(block).join('\n')
