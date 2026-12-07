const { readData } = require('./data')

const DAY = 24 * 60 * 60 * 1000

/** Members whose renewal falls between today and `days` days from now. */
function dueWithin(members, today, days) {
  const start = today.getTime()
  const end = start + days * DAY
  return members.filter((member) => {
    const renews = new Date(member.renews_on).getTime()
    return renews >= start && renews <= end
  })
}

if (require.main === module) {
  const on = process.argv.indexOf('--on')
  const today = on === -1 ? new Date() : new Date(`${process.argv[on + 1]}T00:00:00`)
  today.setHours(0, 0, 0, 0)
  const due = dueWithin(readData('members.csv'), today, 30)
  console.log(`Renewals due in the 30 days from ${today.toDateString()}: ${due.length}`)
  for (const m of due) console.log(`  ${m.id}  ${m.name.padEnd(20)} ${m.category.padEnd(8)} renews ${m.renews_on}`)
  if (due.length > 0) console.log('Send the reminder from Tallyhythe: Members, Renewals, select these members, Remind.')
}

module.exports = { dueWithin }
