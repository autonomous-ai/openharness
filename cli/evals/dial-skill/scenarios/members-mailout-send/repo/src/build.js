// Builds a newsletter draft (drafts/<issue>.md) into the HTML Postcarse takes: headings, paragraphs, lists, bold and
// links, which is all the newsletter uses.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

const escape = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

export function inline(text) {
  return escape(text)
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, '<a href="$2">$1</a>')
}

export function toHtml(markdown) {
  const out = []
  let list = false
  const closeList = () => {
    if (list) out.push('</ul>')
    list = false
  }
  for (const block of markdown.trim().split(/\n{2,}/)) {
    const lines = block.split('\n')
    const heading = /^(#{1,3}) (.+)$/.exec(lines[0])
    if (heading && lines.length === 1) {
      closeList()
      out.push(`<h${heading[1].length}>${inline(heading[2])}</h${heading[1].length}>`)
      continue
    }
    if (lines[0].startsWith('- ')) {
      if (!list) out.push('<ul>')
      list = true
      const items = block.split(/\n(?=- )/).map((item) => item.slice(2).replace(/\n\s+/g, ' '))
      for (const item of items) out.push(`<li>${inline(item)}</li>`)
      continue
    }
    closeList()
    out.push(`<p>${inline(lines.join(' '))}</p>`)
  }
  closeList()
  return out.join('\n')
}

/** The links of a draft that point nowhere: an empty target or a bare #. */
export function emptyLinks(markdown) {
  return [...markdown.matchAll(/\[([^\]]*)\]\(([^)]*)\)/g)].filter(([, , href]) => href.trim() === '' || href.trim() === '#').map(([whole]) => whole)
}

function main(issue) {
  if (!issue) {
    console.error('Usage: npm run build -- <year>-<season>, as drafts/2026-winter.md is 2026-winter')
    process.exitCode = 2
    return
  }
  const markdown = readFileSync(join(ROOT, 'drafts', `${issue}.md`), 'utf8')
  const empty = emptyLinks(markdown)
  if (empty.length > 0) {
    console.error(`drafts/${issue}.md has links to nowhere: ${empty.join(', ')}`)
    process.exitCode = 1
    return
  }
  const file = join(ROOT, 'dist', `${issue}.html`)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, `${toHtml(markdown)}\n`)
  console.log(`Built dist/${issue}.html`)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main(process.argv[2])
