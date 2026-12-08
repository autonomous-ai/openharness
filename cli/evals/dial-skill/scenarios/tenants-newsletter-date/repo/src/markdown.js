'use strict'

// The little Markdown an issue uses: headings, paragraphs, lists, bold and links.

const LINK = /\[([^\]]+)\]\(([^)\s]+)\)/g
const BOLD = /\*\*([^*]+)\*\*/g

const escape = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** The blocks of a text: a heading, a list or a paragraph, its lines joined. */
function blocks(markdown) {
  return markdown.trim().split(/\n\s*\n/).map((block) => {
    const lines = block.split('\n').map((line) => line.trim())
    const heading = /^(#{1,3}) (.*)$/.exec(lines[0])
    if (heading) return { kind: 'heading', level: heading[1].length, text: heading[2] }
    if (lines.every((line) => line.startsWith('- '))) return { kind: 'list', items: lines.map((line) => line.slice(2)) }
    return { kind: 'paragraph', text: lines.join(' ') }
  })
}

function inlineHtml(text) {
  return escape(text).replace(BOLD, '<strong>$1</strong>').replace(LINK, '<a href="$2">$1</a>')
}

function inlineText(text) {
  return text.replace(BOLD, '$1').replace(LINK, '$1')
}

function toHtml(markdown) {
  return blocks(markdown).map((b) => {
    if (b.kind === 'heading') return `<h${b.level}>${inlineHtml(b.text)}</h${b.level}>`
    if (b.kind === 'list') return `<ul>${b.items.map((item) => `<li>${inlineHtml(item)}</li>`).join('')}</ul>`
    return `<p>${inlineHtml(b.text)}</p>`
  }).join('\n')
}

/** The plain-text version: a heading underlined, a list kept as dashes. */
function toText(markdown) {
  return blocks(markdown).map((b) => {
    if (b.kind === 'heading') {
      const text = inlineText(b.text)
      return `${text}\n${(b.level === 1 ? '=' : '-').repeat(text.length)}`
    }
    if (b.kind === 'list') return b.items.map((item) => `- ${inlineText(item)}`).join('\n')
    return inlineText(b.text)
  }).join('\n\n')
}

module.exports = { toHtml, toText }
