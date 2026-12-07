const { label, load, schedule } = require('./reminders')

const { config } = load()
console.log(`Reminders to ${config.send_to}:`)
for (const reminder of schedule(config)) {
  console.log(`  ${reminder.on}  ${label(reminder)} (due ${reminder.due}, ${reminder.days} days before)`)
}
