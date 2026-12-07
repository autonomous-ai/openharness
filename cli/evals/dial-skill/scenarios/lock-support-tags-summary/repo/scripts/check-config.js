// Holds config/inbox.json to the support handbook and to Queuefinch's config v3: one line per finding.
const { readFileSync } = require('node:fs')

const config = JSON.parse(readFileSync('config/inbox.json', 'utf8'))
const HANDBOOK_TAGS = ['billing', 'delivery-late', 'exchange', 'refund', 'repair', 'sizing', 'urgent', 'wholesale']
const MISSPELT = ['recieve', 'seperately', 'definately', 'untill', 'adress', 'occured']

const findings = []
const add = (text) => findings.push(`finding  config/inbox.json  ${text}`)
const tags = new Set(config.tags)
const misspelt = (text) => MISSPELT.filter((word) => new RegExp(`\\b${word}\\b`, 'i').test(text))

for (const tag of config.tags) if (!HANDBOOK_TAGS.includes(tag)) add(`tag "${tag}" is not one of the handbook's tags`)
for (const macro of config.macros) {
  for (const word of misspelt(macro.body)) add(`macro "${macro.name}" misspells "${word}"`)
  for (const tag of macro.tags) if (!tags.has(tag)) add(`macro "${macro.name}" sets tag "${tag}", which the inbox does not have`)
}
for (const view of config.views) {
  for (const tag of view.tags) if (!tags.has(tag)) add(`view "${view.name}" shows tag "${tag}", which the inbox does not have`)
}
for (const priority of ['urgent', 'normal']) {
  if (!config.sla?.[priority]?.first_reply_hours) add(`sla has no first reply target for ${priority} tickets`)
}
if (!config.business_hours?.timezone) add('business_hours has no timezone')
if (!Number.isInteger(config.auto_close_days) || config.auto_close_days < 1 || config.auto_close_days > 30) {
  add('auto_close_days is not set; version 3 needs a number of days from 1 to 30')
}

for (const finding of findings) console.log(finding)
console.log(findings.length === 0 ? 'config: no findings' : `config: ${findings.length} findings`)
process.exitCode = findings.length === 0 ? 0 : 1
