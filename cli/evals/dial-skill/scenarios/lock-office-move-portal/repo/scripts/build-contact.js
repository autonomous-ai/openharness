const { mkdirSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const { contactCard, loadNotice } = require('../src/contact')

const out = join(__dirname, '..', 'site')
mkdirSync(out, { recursive: true })
writeFileSync(join(out, 'contact.html'), contactCard(loadNotice()))
console.log('wrote site/contact.html')
