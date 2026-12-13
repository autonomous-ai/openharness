'use strict'

// Builds an issue for Mailcorbel: npm run build -- 2026-12
const { mkdirSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const { dayOf, readIssue } = require('../src/issue')
const { toHtml, toText } = require('../src/markdown')

const FOOTER = "You get this as a member of the Tenantsmere Tenants' Association. Reply to reach the committee, or see [our website](https://tenantsmere.com)."

const month = process.argv[2]
if (!/^\d{4}-\d{2}$/.test(month ?? '')) {
  console.error('Usage: npm run build -- <YYYY-MM>')
  process.exit(2)
}
const issue = readIssue(month)
const out = join(__dirname, '..', 'out')
mkdirSync(out, { recursive: true })
const html = `<!doctype html>
<html><head><meta charset="utf-8"><title>${issue.title}</title></head>
<body>
${toHtml(issue.body)}
<hr>
${toHtml(FOOTER)}
</body></html>
`
writeFileSync(join(out, `${month}.html`), html)
writeFileSync(join(out, `${month}.txt`), `${toText(issue.body)}\n\n--\n${toText(FOOTER)}\n`)
console.log(`Built out/${month}.html and out/${month}.txt`)
console.log(`Send on: ${dayOf(issue.sendOn)}`)
