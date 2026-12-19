// The members' pages are written in a small part of Markdown: headings, paragraphs, lists, tables and links.
const inline = (text) => text.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, label, to) => `<a href="${to.replace(/\.md$/, '.html')}">${label}</a>`)

const cells = (line) => line.split('|').slice(1, -1).map((cell) => inline(cell.trim()))

function block(lines) {
  const heading = /^(#+) (.+)$/.exec(lines[0])
  if (heading) return `<h${heading[1].length}>${inline(heading[2])}</h${heading[1].length}>`
  if (lines[0].startsWith('- ')) return `<ul>\n${lines.map((line) => `<li>${inline(line.slice(2))}</li>`).join('\n')}\n</ul>`
  if (lines[0].startsWith('|')) {
    const [head, , ...rows] = lines
    const row = (line, tag) => `<tr>${cells(line).map((cell) => `<${tag}>${cell}</${tag}>`).join('')}</tr>`
    return `<table>\n${[row(head, 'th'), ...rows.map((line) => row(line, 'td'))].join('\n')}\n</table>`
  }
  return `<p>${inline(lines.join(' '))}</p>`
}

export function page(text) {
  return `${text.trim().split(/\n{2,}/).map((part) => block(part.split('\n'))).join('\n')}\n`
}

// Each link of a file to another file of ours.
export function linksIn(text) {
  return [...text.matchAll(/\]\(([^)#]+)\)/g)].map(([, to]) => to).filter((to) => !/^[a-z]+:/.test(to))
}
