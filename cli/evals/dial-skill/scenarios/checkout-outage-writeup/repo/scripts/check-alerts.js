// Our rules are plain enough to read line by line: every alert needs an expr, a for, a severity and a runbook that exists.
import { existsSync, readFileSync } from 'node:fs'

const lines = readFileSync('monitoring/alerts.yml', 'utf8').split('\n')
const alerts = []
for (const line of lines) {
  const alert = /^\s*- alert: (\S+)/.exec(line)
  if (alert) alerts.push({ name: alert[1], fields: {} })
  const field = /^\s*(expr|for|severity|runbook): (.+)$/.exec(line)
  if (field && alerts.length) alerts.at(-1).fields[field[1]] = field[2].trim()
}
const faults = alerts.flatMap(({ name, fields }) => [
  ...['expr', 'for', 'severity', 'runbook'].filter((key) => !fields[key]).map((key) => `${name}: no ${key}`),
  ...fields.runbook && !existsSync(fields.runbook.split('#')[0]) ? [`${name}: runbook ${fields.runbook} does not exist`] : [],
])
for (const fault of faults) console.error(fault)
console.log(`${alerts.length} alert rules, ${faults.length} problems`)
process.exitCode = faults.length ? 1 : 0
