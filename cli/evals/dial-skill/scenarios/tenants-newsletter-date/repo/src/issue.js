'use strict'

const { readFileSync } = require('node:fs')
const { join } = require('node:path')

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

/** An issue's title, the day it goes out as written (a date, or TBC until the committee agrees one) and its Markdown. */
function readIssue(month) {
  const text = readFileSync(join(__dirname, '..', 'issues', month, 'issue.md'), 'utf8')
  const [, head, body] = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text) ?? []
  if (head === undefined) throw new Error(`issues/${month}/issue.md has no title and send_on at the top`)
  const fields = Object.fromEntries(head.split('\n').map((line) => line.split(/:\s*/, 2)))
  return { title: fields.title, sendOn: fields.send_on, body }
}

/** "Saturday 19 December 2026" for 2026-12-19; anything else as it is written. */
function dayOf(sendOn) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(sendOn ?? '')) return `${sendOn ?? 'TBC'} (no date yet)`
  const date = new Date(`${sendOn}T12:00:00Z`)
  return `${DAYS[date.getUTCDay()]} ${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}`
}

module.exports = { readIssue, dayOf }
