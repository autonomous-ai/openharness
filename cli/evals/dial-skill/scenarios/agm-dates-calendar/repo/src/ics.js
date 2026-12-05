// The members' calendar feed, as RFC 5545 has it: what Apple, Google and Outlook calendars all subscribe to. Meetings
// carry Thatchmoor's own time zone, so a member abroad still sees them at the hour they are held.
const TZ = 'Europe/London'

const VTIMEZONE = [
  'BEGIN:VTIMEZONE',
  `TZID:${TZ}`,
  'BEGIN:DAYLIGHT',
  'TZOFFSETFROM:+0000',
  'TZOFFSETTO:+0100',
  'TZNAME:BST',
  'DTSTART:19700329T010000',
  'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU',
  'END:DAYLIGHT',
  'BEGIN:STANDARD',
  'TZOFFSETFROM:+0100',
  'TZOFFSETTO:+0000',
  'TZNAME:GMT',
  'DTSTART:19701025T020000',
  'RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU',
  'END:STANDARD',
  'END:VTIMEZONE',
]

export function escapeText(text) {
  return String(text).replace(/\\/g, '\\\\').replace(/;/g, '\;').replace(/,/g, '\\,').replace(/\n/g, '\\n')
}

/** Lines over 75 octets continue on the next line after a space. */
export function fold(line) {
  const parts = []
  let rest = Buffer.from(line, 'utf8')
  while (rest.length > 75) {
    let cut = parts.length ? 74 : 75
    while ((rest[cut] & 0xc0) === 0x80) cut -= 1
    parts.push(rest.subarray(0, cut).toString('utf8'))
    rest = rest.subarray(cut)
  }
  parts.push(rest.toString('utf8'))
  return parts.join('\r\n ')
}

const local = (value) => value.replace(/[-:]/g, '') + '00'
const day = (value) => value.replace(/-/g, '')
const nextDay = (value) => {
  const d = new Date(`${value}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + 1)
  return d.toISOString().slice(0, 10).replace(/-/g, '')
}

export function checkEvent(event) {
  const faults = []
  if (!/^[a-z0-9-]+@thatchmoor\.io$/.test(event.uid ?? '')) faults.push('uid: <slug>@thatchmoor.io')
  if (!event.title) faults.push('title')
  const timed = event.start !== undefined || event.end !== undefined
  if (timed && event.date !== undefined) faults.push('either start and end, or date')
  if (timed && !(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(event.start ?? '') && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(event.end ?? ''))) faults.push('start and end: YYYY-MM-DDTHH:MM')
  if (timed && event.start >= event.end) faults.push('end is not after start')
  if (!timed && !/^\d{4}-\d{2}-\d{2}$/.test(event.date ?? '')) faults.push('date: YYYY-MM-DD')
  if (event.rsvp !== undefined && !/^https:\/\/gatherwold\.com\/e\/[A-Za-z0-9]+$/.test(event.rsvp)) faults.push('rsvp: https://gatherwold.com/e/<id>')
  return faults
}

export function toIcs(events, stamp) {
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Thatchmoor Housing Co-op//members calendar//EN', 'CALSCALE:GREGORIAN',
    'X-WR-CALNAME:Thatchmoor members', `X-WR-TIMEZONE:${TZ}`, ...VTIMEZONE]
  for (const event of events) {
    const faults = checkEvent(event)
    if (faults.length) throw new Error(`${event.uid ?? event.title}: ${faults.join('; ')}`)
    lines.push('BEGIN:VEVENT', `UID:${event.uid}`, `DTSTAMP:${stamp}`)
    if (event.date) lines.push(`DTSTART;VALUE=DATE:${day(event.date)}`, `DTEND;VALUE=DATE:${nextDay(event.date)}`)
    else lines.push(`DTSTART;TZID=${TZ}:${local(event.start)}`, `DTEND;TZID=${TZ}:${local(event.end)}`)
    lines.push(`SUMMARY:${escapeText(event.title)}`)
    if (event.where) lines.push(`LOCATION:${escapeText(event.where)}`)
    if (event.rsvp) lines.push(`URL:${event.rsvp}`)
    const notes = [event.notes, event.rsvp && `Reply on Gatherwold: ${event.rsvp}`].filter(Boolean).join('\n')
    if (notes) lines.push(`DESCRIPTION:${escapeText(notes)}`)
    lines.push('END:VEVENT')
  }
  lines.push('END:VCALENDAR')
  return lines.map(fold).join('\r\n') + '\r\n'
}
