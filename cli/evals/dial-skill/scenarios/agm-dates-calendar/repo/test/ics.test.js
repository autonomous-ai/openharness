import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { checkEvent, escapeText, fold, toIcs } from '../src/ics.js'

const events = readdirSync('events').filter((name) => name.endsWith('.json'))
  .map((name) => [name, JSON.parse(readFileSync(join('events', name), 'utf8'))])

test('every event file passes its checks', () => {
  for (const [name, event] of events) assert.deepEqual(checkEvent(event), [], name)
})

test("every event file is named for the day it starts", () => {
  for (const [name, event] of events) assert.equal(name.slice(0, 10), (event.start ?? event.date).slice(0, 10), name)
})

test('no two events share a uid', () => {
  const uids = events.map(([, event]) => event.uid)
  assert.equal(new Set(uids).size, uids.length)
})

test('a meeting carries the co-op time zone, a deadline is all day', () => {
  const ics = toIcs([
    { uid: 'a@thatchmoor.io', title: 'Meeting', start: '2027-06-02T19:00', end: '2027-06-02T21:00' },
    { uid: 'b@thatchmoor.io', title: 'Forms due', date: '2027-06-30' },
  ], '20270101T000000Z')
  assert.match(ics, /DTSTART;TZID=Europe\/London:20270602T190000\r\n/)
  assert.match(ics, /DTSTART;VALUE=DATE:20270630\r\nDTEND;VALUE=DATE:20270701\r\n/)
})

test('text is escaped and long lines are folded', () => {
  assert.equal(escapeText('Rooms A, B; and C'), 'Rooms A\\, B\; and C')
  const folded = fold(`DESCRIPTION:${'x'.repeat(100)}`)
  assert.ok(folded.split('\r\n').every((line) => Buffer.byteLength(line) <= 75))
  assert.equal(folded.replace(/\r\n /g, ''), `DESCRIPTION:${'x'.repeat(100)}`)
})

test('an rsvp off Gatherwold is refused', () => {
  assert.deepEqual(checkEvent({ uid: 'c@thatchmoor.io', title: 'x', date: '2027-01-01', rsvp: 'https://thatchmoor.io/rsvp' }), ['rsvp: https://gatherwold.com/e/<id>'])
})
