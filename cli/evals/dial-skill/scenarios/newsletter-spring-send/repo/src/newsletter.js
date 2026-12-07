const escape = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const inline = (text) => escape(text).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')

/** An issue's Markdown (headings, paragraphs, lists, bold) as the template's body, and its title. */
export function render(markdown) {
  const blocks = markdown.trim().split(/\n{2,}/)
  const title = blocks[0].replace(/^#\s+/, '')
  const body = blocks.map((block) => {
    if (block.startsWith('## ')) return `<h2 style="font-size:20px">${inline(block.slice(3))}</h2>`
    if (block.startsWith('# ')) return `<h1 style="font-size:28px">${inline(block.slice(2))}</h1>`
    if (block.startsWith('- ')) return `<ul>${block.split('\n').map((line) => `<li>${inline(line.slice(2))}</li>`).join('')}</ul>`
    return `<p>${inline(block.replace(/\n/g, ' '))}</p>`
  }).join('\n')
  return { title, body }
}

export function fill(template, values) {
  return template.replace(/\{\{(\w+)\}\}/g, (_, name) => values[name] ?? '')
}
