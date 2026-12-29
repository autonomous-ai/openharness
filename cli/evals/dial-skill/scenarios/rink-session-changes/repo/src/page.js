const { mkdirSync, readFileSync, writeFileSync } = require('node:fs')
const path = require('node:path')
const { readSessions, top } = require('./sessions')
const { byDay } = require('./timetable')

const MONTH = '2027-01'
const escape = (text) => text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])

function renderPage(sessions, template) {
  const rows = byDay(sessions).map(([day, list]) =>
    `    <tr><th>${day}</th><td>${list.map((s) => `${s.start}-${s.end} ${escape(s.name)}`).join('<br>')}</td></tr>`).join('\n')
  return template.replace('{{month}}', 'January 2027').replace('{{rows}}', rows)
}

if (require.main === module) {
  const template = readFileSync(path.join(top, 'templates', 'timetable.html'), 'utf8')
  mkdirSync(path.join(top, 'out'), { recursive: true })
  writeFileSync(path.join(top, 'out', 'timetable.html'), renderPage(readSessions(MONTH).sessions, template))
  console.log('out/timetable.html written')
}

module.exports = { renderPage }
