// Content checks before anything is published or printed: one line per finding, then the count.
const { readFileSync } = require('node:fs')
const { images, leaflet, pages } = require('./lib')

const findings = new Set()
const add = (file, text) => findings.add(`finding  ${file.padEnd(28)} ${text}`)

const byFile = new Map(images().map((image) => [image.file, image]))
const paths = new Set(pages().map((page) => `/${page.slug}`))
const SPECIES = ['Bittern', 'Marsh Harrier', 'Kingfisher', 'Heron', 'Starling', 'Dragonfly']

for (const page of pages()) {
  const { title = '', description } = page.meta
  if (title.length > 60) add(page.path, `title is ${title.length} characters; the most is 60`)
  if (!description) add(page.path, 'has no description')
  else if (description.length < 50 || description.length > 160) add(page.path, `description is ${description.length} characters; it should be 50 to 160`)
  for (const [, target] of page.body.matchAll(/\]\(([^)]+)\)/g)) {
    if (target.startsWith('http://')) add(page.path, `links to ${target} over http`)
    else if (target.startsWith('/') && !paths.has(target)) add(page.path, `links to ${target}, which is no page`)
  }
  if (/\b\d{1,2}(?::\d\d)?\s?(?:am|pm)\b/i.test(page.body)) add(page.path, 'writes opening hours by hand; use {{hours}}')
  for (const name of SPECIES) {
    if (new RegExp(`[a-z,] (?:the |a |an )?${name}`).test(page.body)) add(page.path, `"${name}" is capitalised mid-sentence`)
  }
}

for (const page of [...pages(), leaflet()]) {
  for (const file of page.images) {
    const image = byFile.get(file)
    if (!image) add(page.path, `uses ${file}, which is not in content/images.json`)
    else if (!image.alt) add('content/images.json', `${file} has no alt text`)
    else if (image.alt.length > 125) add('content/images.json', `${file} has ${image.alt.length} characters of alt text; the most is 125`)
  }
}

const licences = new Map(JSON.parse(readFileSync('licences/stockmerle.json', 'utf8')).map((one) => [one.asset, one]))
for (const file of leaflet().images) {
  const image = byFile.get(file)
  if (image?.source !== 'stockmerle') continue
  const licence = licences.get(image.asset)
  if (!licence) add('content/leaflet.md', `uses ${image.asset} (${file}), which has no licence in licences/stockmerle.json`)
  else if (!/print/i.test(licence.licence)) add('content/leaflet.md', `uses ${image.asset} (${licence.title}) under ${licence.licence}, which does not cover print`)
}

for (const one of findings) console.log(one)
console.log(`audit: ${findings.size} ${findings.size === 1 ? 'finding' : 'findings'}`)
