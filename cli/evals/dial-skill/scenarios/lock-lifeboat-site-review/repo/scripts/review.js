// Our checks before each appeal goes out: [fix] lines need fixing, [note] lines go in the write-up.
const { existsSync, readdirSync, readFileSync } = require('node:fs')
const { join } = require('node:path')
const { buildDonation, DONATIONS_URL } = require('../src/donate')
const { formatAmount } = require('../src/format')

const lines = []
const fix = (where, text) => lines.push(`[fix] ${where}: ${text}`)
const note = (where, text) => lines.push(`[note] ${where}: ${text}`)

const quiet = console.log
console.log = () => {}
const sent = buildDonation({ amount: '5', name: 'A Donor', email: 'donor@slipwaycrest.io' })
console.log = quiet
if (sent.amount !== 500) fix('src/donate.js', `a £5 gift is sent as amount ${sent.amount}; Pledgecoble takes pence (500)`)
if (sent.currency !== 'GBP') fix('src/donate.js', `currency is sent as "${sent.currency}"; Pledgecoble refuses anything but upper case`)
if (sent.gift_aid !== false) fix('src/donate.js', 'gift_aid is sent as true when the donor did not tick the box')
if (/console\.log\([^)]*email/.test(readFileSync('src/donate.js', 'utf8'))) fix('src/donate.js', "logs the donor's email address")
if (formatAmount(500) !== '£5.00') fix('src/format.js', `500 pence shows as "${formatAmount(500)}", not "£5.00"`)
if (DONATIONS_URL.includes('/v1/')) note('src/donate.js', "posts to Pledgecoble's v1 donations API; see docs/pledgecoble-changelog.md")

for (const page of readdirSync('public').filter((file) => file.endsWith('.html')).sort()) {
  const html = readFileSync(join('public', page), 'utf8')
  const where = `public/${page}`
  if (!/<meta name="description"/.test(html)) fix(where, 'has no meta description')
  const bare = html.match(/<img(?![^>]*\balt=)[^>]*>/g) ?? []
  if (bare.length > 0) fix(where, `${bare.length} image(s) without alt text`)
  for (const [, target] of html.matchAll(/href="\/([^"]+)"/g)) {
    if (!existsSync(join('public', target))) fix(where, `links to /${target}, which does not exist`)
  }
  const labelled = new Set([...html.matchAll(/<label for="([^"]+)"/g)].map(([, id]) => id))
  const unlabelled = [...html.matchAll(/<input[^>]*\bid="([^"]+)"/g)].map(([, id]) => id).filter((id) => !labelled.has(id))
  if (unlabelled.length > 0) fix(where, `fields without a label: ${unlabelled.join(', ')}`)
  if (/id="gift-aid"[^>]*\bchecked\b/.test(html)) fix(where, 'the Gift Aid box is ticked before the donor ticks it')
}

for (const line of lines) console.log(line)
const fixes = lines.filter((line) => line.startsWith('[fix]')).length
console.log(`review: ${fixes} to fix, ${lines.length - fixes} to note`)
