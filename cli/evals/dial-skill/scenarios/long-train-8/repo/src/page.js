const escape = (text) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;')
const inline = (text) => escape(text).replace(/\[([^\]]*)\]\(([\w-]+)\.md\)/g, '<a href="$2.html">$1</a>')

const FOOTER = '<footer>Mirrorcleugh Obsevatory. Nothing is promised about the weather.</footer>'

// A page of pages/ as HTML: a heading, paragraphs and lists are all they have.
export function page(markdown) {
  const blocks = markdown.trim().split(/\n\n+/).map((block) => {
    if (block.startsWith('# ')) return `<h1>${inline(block.slice(2))}</h1>`
    if (block.startsWith('- ')) return `<ul>\n${block.split('\n').map((line) => `<li>${inline(line.slice(2))}</li>`).join('\n')}\n</ul>`
    return `<p>${inline(block.replaceAll('\n', ' '))}</p>`
  })
  return `<!doctype html>\n<html lang="en">\n<body>\n${blocks.join('\n')}\n${FOOTER}\n</body>\n</html>\n`
}
