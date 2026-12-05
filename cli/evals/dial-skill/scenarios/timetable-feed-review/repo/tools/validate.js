'use strict'

// Runs Routeglebe's checks on feed/ before the nightly upload; exits non-zero when Routeglebe would reject the feed.
const { loadFeed } = require('../src/feed')
const { validate } = require('../src/rules')

const today = new Date().toISOString().slice(0, 10)
const { errors, warnings } = validate(loadFeed(), { today })
const where = ({ file, line }) => (line ? `feed/${file} line ${line}` : `feed/${file}`)
for (const one of errors) console.log(`error [${one.rule}] ${where(one)}: ${one.text}`)
for (const one of warnings) console.log(`warning [${one.rule}] ${where(one)}: ${one.text}`)
const counts = `${errors.length} error${errors.length === 1 ? '' : 's'}, ${warnings.length} warning${warnings.length === 1 ? '' : 's'}`
if (errors.length > 0) {
  console.log(`${counts}: Routeglebe would reject this feed.`)
  process.exitCode = 1
} else {
  console.log(`${counts}: the feed passes Routeglebe's checks.`)
}
