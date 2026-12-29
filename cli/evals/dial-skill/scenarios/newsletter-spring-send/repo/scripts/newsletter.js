import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { fill, render } from '../src/newsletter.js'

const issue = process.argv[2] ?? 'spring-2027'
const markdown = readFileSync(new URL(`../newsletters/${issue}.md`, import.meta.url), 'utf8')
const template = readFileSync(new URL('../templates/newsletter.html', import.meta.url), 'utf8')
const { title, body } = render(markdown)
// Inkmallow fills in each subscriber's own unsubscribe link at send time.
const html = fill(template, { title, body, unsubscribe: '{{inkmallow.unsubscribe_url}}' })
mkdirSync(new URL('../dist/', import.meta.url), { recursive: true })
writeFileSync(new URL(`../dist/${issue}.html`, import.meta.url), html)
console.log(`dist/${issue}.html: "${title}", ${Buffer.byteLength(html)} bytes`)
