// Run each morning by the office server's cron: today's reminders become Grantlathe tasks for the assignee, and
// Grantlathe emails them. Without --send it only prints them.
const { createGrantlathe } = require('./grantlathe')
const { label, load, schedule } = require('./reminders')

async function main() {
  const { config } = load()
  const today = new Date().toISOString().slice(0, 10)
  const due = schedule(config).filter((reminder) => reminder.on === today)
  if (!process.argv.includes('--send')) {
    for (const reminder of due) console.log(`${label(reminder)} is due ${reminder.due}`)
    console.log(`${due.length} reminder(s) today; run with --send to post them to Grantlathe`)
    return
  }
  const grantlathe = createGrantlathe()
  for (const reminder of due) {
    await grantlathe.createTask({ grant: reminder.grant, title: `${label(reminder)} is due ${reminder.due}`, dueOn: reminder.due, assignee: config.assignee })
  }
  console.log(`${due.length} reminder(s) posted`)
}

main().catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
