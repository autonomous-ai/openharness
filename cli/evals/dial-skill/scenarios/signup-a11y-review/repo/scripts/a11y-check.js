// The rules in docs/accessibility.md, checked on every page in site/ and every stylesheet in site/css/. Pages are plain
// hand-written HTML, so reading tags by pattern is enough; a widget's runtime markup is out of its reach by design.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const MIN_CONTRAST = 4.5
// Each text colour and the colour it sits on.
const PAIRS = [
  ['--color-text', '--color-bg'],
  ['--color-hint', '--color-bg'],
  ['--color-error', '--color-bg'],
  ['--color-link', '--color-bg'],
  ['--color-on-accent', '--color-accent'],
]
const UNLABELLED_TYPES = ['hidden', 'submit', 'button', 'reset', 'image']

const filesIn = (dir, ext) => readdirSync(dir).filter((name) => name.endsWith(ext)).map((name) => join(dir, name))
const attrs = (tag) => Object.fromEntries([...tag.matchAll(/([\w-]+)(?:="([^"]*)")?/g)].slice(1).map(([, key, value]) => [key, value ?? '']))

function pageFaults(path) {
  const html = readFileSync(path, 'utf8')
  const tags = (name) => [...html.matchAll(new RegExp(`<${name}\\b[^>]*>`, 'g'))].map(([tag]) => ({ tag, ...attrs(tag) }))
  const labelled = new Set(tags('label').map((label) => label.for).filter(Boolean))
  const fields = [...tags('input'), ...tags('select'), ...tags('textarea')].filter((field) => !UNLABELLED_TYPES.includes(field.type))
  const described = new Set(fields.flatMap((field) => (field['aria-describedby'] ?? '').split(/\s+/)).filter(Boolean))
  return [
    ...fields.filter((field) => !(field.id && labelled.has(field.id)) && field['aria-label'] === undefined && field['aria-labelledby'] === undefined)
      .map((field) => `${path}: the field ${field.id ? `#${field.id}` : field.tag} has no label`),
    ...tags('[a-z]+').filter((el) => /\bfield-error\b/.test(el.class ?? '') && !described.has(el.id))
      .map((el) => `${path}: the error ${el.id ? `#${el.id}` : el.tag} is tied to no field (aria-describedby)`),
    ...tags('img').filter((img) => img.alt === undefined).map((img) => `${path}: <img src="${img.src}"> has no alt`),
  ]
}

function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function contrast(a, b) {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (light + 0.05) / (dark + 0.05)
}

function tokenFaults(path) {
  const tokens = Object.fromEntries([...readFileSync(path, 'utf8').matchAll(/(--color-[\w-]+):\s*(#[0-9a-fA-F]{6})/g)].map(([, name, hex]) => [name, hex]))
  return PAIRS.filter(([fg, bg]) => tokens[fg] && tokens[bg]).flatMap(([fg, bg]) => {
    const ratio = contrast(tokens[fg], tokens[bg])
    return ratio < MIN_CONTRAST ? [`${path}: ${fg} (${tokens[fg]}) on ${bg} (${tokens[bg]}) has contrast ${ratio.toFixed(2)}:1, under ${MIN_CONTRAST}:1`] : []
  })
}

function styleFaults(path) {
  return readFileSync(path, 'utf8').split('\n').flatMap((line, i) =>
    (/\boutline\s*:\s*(none|0)\b/.test(line) ? [`${path}:${i + 1}: removes the focus outline`] : []))
}

const pages = filesIn('site', '.html')
const sheets = filesIn(join('site', 'css'), '.css')
const faults = [
  ...pages.flatMap(pageFaults),
  ...tokenFaults(join('site', 'css', 'tokens.css')),
  ...sheets.flatMap(styleFaults),
]
for (const fault of faults) console.error(fault)
if (faults.length) {
  console.error(`${faults.length} accessibility problem${faults.length === 1 ? '' : 's'} (rules: docs/accessibility.md)`)
  process.exitCode = 1
} else {
  const count = (n, noun) => `${n} ${noun}${n === 1 ? '' : 's'}`
  console.log(`No accessibility problems in ${count(pages.length, 'page')} and ${count(sheets.length, 'stylesheet')}.`)
}
