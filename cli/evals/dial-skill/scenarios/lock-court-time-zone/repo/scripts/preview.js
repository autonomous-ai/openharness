const { readFileSync } = require('node:fs')
const club = require('../config/club.json')
const { confirmation } = require('../src/email')

const file = process.argv[2]
if (!file) {
  console.error('usage: npm run preview -- <booking.created payload, as JSON>')
  process.exit(1)
}
const { booking } = JSON.parse(readFileSync(file, 'utf8'))
const mail = confirmation(booking, club)
console.log(`To: member ${mail.to}\nSubject: ${mail.subject}\n\n${mail.body}`)
