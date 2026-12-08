'use strict'

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december']

/** The year a catalogue date falls in, or null when it gives none: 1923-05-14, 14 August 1936, May 1923 and 1908 are
 *  read (docs/cataloguing.md). */
function yearOf(date) {
  const text = String(date ?? '').trim()
  let m = /^(\d{4})-\d{2}-\d{2}$/.exec(text)
  if (m) return Number(m[1])
  m = /^(?:\d{1,2} )?([A-Za-z]+) (\d{4})$/.exec(text)
  if (m && MONTHS.includes(m[1].toLowerCase())) return Number(m[2])
  m = /^(\d{4})$/.exec(text)
  if (m) return Number(m[1])
  return null
}

module.exports = { yearOf }
