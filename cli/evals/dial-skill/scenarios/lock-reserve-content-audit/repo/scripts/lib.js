const { readdirSync, readFileSync } = require('node:fs')
const { basename, join } = require('node:path')

// A content file: front matter between --- lines (one `key: value` a line), then Markdown.
function parse(path) {
  const text = readFileSync(path, 'utf8')
  const [, head = '', body = text] = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text) ?? []
  const meta = Object.fromEntries(head.split('\n').filter(Boolean).map((line) => {
    const at = line.indexOf(':')
    return [line.slice(0, at).trim(), line.slice(at + 1).trim()]
  }))
  const images = meta.images ? meta.images.split(',').map((file) => file.trim()) : []
  return { path, meta, images, body }
}

function pages() {
  return readdirSync(join('content', 'pages')).filter((file) => file.endsWith('.md')).sort().map((file) => {
    const name = basename(file, '.md')
    return { slug: name === 'index' ? '' : name, ...parse(join('content', 'pages', file)) }
  })
}

const leaflet = () => parse(join('content', 'leaflet.md'))
const images = () => JSON.parse(readFileSync(join('content', 'images.json'), 'utf8'))
const hours = () => JSON.parse(readFileSync(join('content', 'hours.json'), 'utf8')).text

module.exports = { pages, leaflet, images, hours }
