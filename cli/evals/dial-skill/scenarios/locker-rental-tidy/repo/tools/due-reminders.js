'use strict'

const { reminders } = require('../config/reminders.json')

const today = process.argv[2] ?? new Date().toISOString().slice(0, 10)
const due = reminders.filter((reminder) => reminder.send_on >= today).sort((a, b) => a.send_on.localeCompare(b.send_on))
for (const reminder of due) console.log(`${reminder.send_on}  ${reminder.id.padEnd(20)} ${reminder.subject}`)
