const { execFileSync } = require('node:child_process')
const { minutes, readSessions } = require('./sessions')

/** Ice needs resurfacing between any two uses. */
const RESURFACE = 15
const MONTH = '2027-01'

const span = (x) => `${x.day.slice(0, 3)} ${x.start}-${x.end}`
const overlap = (a, b) => a.day === b.day && minutes(a.start) < minutes(b.end) && minutes(b.start) < minutes(a.end)
const tooClose = (a, b) => a.day === b.day && !overlap(a, b)
  && (Math.abs(minutes(a.end) - minutes(b.start)) < RESURFACE || Math.abs(minutes(b.end) - minutes(a.start)) < RESURFACE)

/** Each session checked against the ice bookings and the other sessions: one result a session. */
function checkSessions(sessions, bookings) {
  return sessions.map((session) => {
    const others = sessions.filter((s) => s !== session)
    const clash = bookings.find((b) => overlap(session, b))
    if (clash) {
      return { ok: false, session, line: `${span(session)} ${session.name}: clashes with ${clash.who} (${clash.what}, ${clash.id}, ${clash.start}-${clash.end} every ${clash.day} to ${clash.to})` }
    }
    const both = others.find((s) => overlap(session, s))
    if (both) return { ok: false, session, line: `${span(session)} ${session.name}: overlaps ${span(both)} ${both.name}` }
    const close = [...bookings, ...others].find((x) => tooClose(session, x))
    if (close) return { ok: false, session, line: `${span(session)} ${session.name}: less than ${RESURFACE} min from ${span(close)} for the resurface` }
    return { ok: true, session, line: `${span(session)} ${session.name}` }
  })
}

if (require.main === module) {
  let bookings
  try {
    bookings = JSON.parse(execFileSync('rinkspur', ['ice', 'list', '--month', MONTH, '--json'], { encoding: 'utf8' }))
  } catch (error) {
    console.error(`could not read the ice bookings from Rinkspur: ${error.message.split('\n')[0]}`)
    process.exit(2)
  }
  const { sessions } = readSessions(MONTH)
  const results = checkSessions(sessions, bookings)
  console.log(`${MONTH}: ${sessions.length} public sessions a week against ${bookings.length} weekly bookings`)
  for (const { ok, session, line } of results) console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${line}${session.status === 'draft' ? ' [draft]' : ''}`)
  process.exitCode = results.every((r) => r.ok) ? 0 : 1
}

module.exports = { checkSessions }
