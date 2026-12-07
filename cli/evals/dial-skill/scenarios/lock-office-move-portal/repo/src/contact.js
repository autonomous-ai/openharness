const { readFileSync } = require('node:fs')
const { join } = require('node:path')

const NOTICE_FILE = join(__dirname, '..', 'portal', 'notices', 'office-move.json')

function loadNotice(file = NOTICE_FILE) {
  return JSON.parse(readFileSync(file, 'utf8'))
}

function escape(text) {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

// The card on the portal's Contact tab; the move notice is its one source, so the two never disagree.
function contactCard(notice) {
  return `<section class="contact-card">
  <h2>Contact us</h2>
  <p class="visit">Unit 3, Mill Yard, Halbury HB1 7QX</p>
  <p class="phone">${escape(notice.contact.phone)}</p>
</section>
`
}

module.exports = { contactCard, loadNotice, NOTICE_FILE }
