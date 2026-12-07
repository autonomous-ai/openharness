const { mkdirSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const { hours, images, leaflet, pages } = require('./lib')

const byFile = new Map(images().map((image) => [image.file, image]))

function render(page) {
  const blocks = page.body.replaceAll('{{hours}}', hours()).trim().split(/\n{2,}/).map((block) => {
    const text = block.replace(/\n/g, ' ').replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2">$1</a>')
    const heading = /^(#{1,3}) (.*)$/.exec(text)
    return heading ? `<h${heading[1].length}>${heading[2]}</h${heading[1].length}>` : `<p>${text}</p>`
  })
  const pictures = page.images.map((file) => `<img src="/images/${file}" alt="${byFile.get(file)?.alt ?? ''}">`)
  const description = page.meta.description ? `<meta name="description" content="${page.meta.description}">\n` : ''
  return `<!doctype html>
<html lang="en-GB">
<head>
<meta charset="utf-8">
<title>${page.meta.title}</title>
${description}</head>
<body>
${[...pictures, ...blocks].join('\n')}
</body>
</html>
`
}

mkdirSync('dist', { recursive: true })
for (const page of pages()) writeFileSync(join('dist', `${page.slug || 'index'}.html`), render(page))
mkdirSync('print', { recursive: true })
writeFileSync(join('print', 'leaflet.html'), render(leaflet()))
console.log(`built ${pages().length} pages and the leaflet`)
