const test = require('node:test')
const assert = require('node:assert/strict')
const { contactCard, loadNotice } = require('../src/contact')

const notice = loadNotice()

test('the banner fits within the limits Docketfern sets', () => {
  assert.ok(notice.banner.title.length > 0 && notice.banner.title.length <= 60)
  assert.ok(notice.banner.body.length > 0 && notice.banner.body.length <= 240)
})

test('the notice says where clients post their papers', () => {
  const address = notice.documents_address
  assert.ok(address, 'no documents_address')
  assert.ok(address.lines.length >= 1 && address.lines.length <= 4)
  assert.match(address.postcode, /^[A-Z]{1,2}\d{1,2} \d[A-Z]{2}$/)
})

test('the notice says where calls go during move week', () => {
  assert.equal(typeof notice.contact.phone_note, 'string')
  assert.ok(notice.contact.phone_note.length > 0 && notice.contact.phone_note.length <= 140)
})

test('the contact card shows the documents address and the move-week phone note', () => {
  const card = contactCard(notice)
  assert.match(card, /class="documents"/)
  assert.ok(card.includes(notice.documents_address.postcode))
  assert.match(card, /class="phone-note"/)
})
