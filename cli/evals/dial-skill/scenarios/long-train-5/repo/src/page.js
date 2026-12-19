// The pages, from their Markdown: headings, paragraphs, lists and links are all they use.
import { long, total } from './duration.js'
import { slug } from './slug.js'

const inline = (text) => text.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2">$1</a>')

const TRANSCRIPT = { file: 'Read it', paper: 'On paper, ask us', none: 'Not yet' }

function row({ id, speaker, year, place, minutes, transcript, rights, note }) {
  const about = rights === 'family' ? '' : note
  return `<tr id="${id}"><td>${speaker}</td><td>${year}</td><td><a href="/places#${slug(place)}">${place}</a></td><td>${long(minutes)}</td><td>${about}</td><td>${TRANSCRIPT[transcript]}</td></tr>`
}

export function tapeTable({ tapes }) {
  return ['<table>', '<tr><th>Who</th><th>Year</th><th>Where</th><th>Length</th><th>About</th><th>Transcript</th></tr>', ...tapes.map(row), '</table>',
    `<p>${tapes.length} tapes, ${total(tapes)}</p>`].join('\n')
}

export const placeList = (places) => places.map((place) => `<h2 id="${slug(place)}">${place}</h2>`).join('\n')

export const glossaryList = (words) => `<dl>\n${words.map(({ word, means }) => `<dt>${word}</dt><dd>${means}</dd>`).join('\n')}\n</dl>`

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
