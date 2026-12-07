const { copyFileSync, mkdirSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const { imageUrl } = require('../src/images')
const works = require('../works.json')

const escape = (text) => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;')

const cards = works.map((work) => `      <li>
        <a href="${imageUrl(work.asset)}">
          <img src="${imageUrl(work.asset)}" alt="" loading="lazy">
        </a>
        <p>${escape(work.title)}, ${escape(work.artist)} (${work.year})</p>
      </li>`)

const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Gesso Yard: works</title>
    <link rel="stylesheet" href="gallery.css">
  </head>
  <body>
    <h1>Gesso Yard</h1>
    <ul class="grid">
${cards.join('\n')}
    </ul>
  </body>
</html>
`

mkdirSync(join(__dirname, '..', 'site'), { recursive: true })
writeFileSync(join(__dirname, '..', 'site', 'index.html'), html)
copyFileSync(join(__dirname, '..', 'site-src', 'gallery.css'), join(__dirname, '..', 'site', 'gallery.css'))
console.log(`Built site/index.html (${works.length} works)`)
