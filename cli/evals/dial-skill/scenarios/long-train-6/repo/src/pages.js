// The pages, from their Markdown: headings, paragraphs, lists and links are all they use.
const inline = (text) => text.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2">$1</a>')
const DAYS = { Mon: 'Mondays', Tue: 'Tuesdays', Wed: 'Wednesdays', Thu: 'Thursdays', Fri: 'Fridays', Sat: 'Saturdays', Sun: 'Sundays' }

export const lessonTable = (lessons) => ['<table>', '<tr><th>Where</th><th>When</th><th>Level</th><th>With</th></tr>',
  ...lessons.map(({ venue, day, start, level, instructor }) => `<tr><td>${venue}</td><td>${DAYS[day]}, ${start}</td><td>${level}</td><td>${instructor.trim()}</td></tr>`),
  '</table>'].join('\n')

// `parts`: what stands in for each {{name}} on a line of its own.
export function render(markdown, parts = {}) {
  return `${markdown.trim().split(/\n{2,}/).map((block) => {
    const part = /^\{\{(\w+)\}\}$/.exec(block)
    if (part) return parts[part[1]] ?? ''
    const heading = /^(#+) (.*)$/.exec(block)
    if (heading) return `<h${heading[1].length}>${heading[2]}</h${heading[1].length}>`
    if (block.startsWith('- ')) return `<ul>\n${block.split(/\n(?=- )/).map((item) => `<li>${inline(item.slice(2).replace(/\n\s*/g, ' '))}</li>`).join('\n')}\n</ul>`
    return `<p>${inline(block.replace(/\n/g, ' '))}</p>`
  }).join('\n')}\n`
}
