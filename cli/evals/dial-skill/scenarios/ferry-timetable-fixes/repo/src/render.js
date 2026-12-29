'use strict'

/** The timetable as the noticeboard prints it: a heading a day, then a line a sailing. */
function renderDays(days) {
  return days.map((day) => [
    day.label,
    ...day.sailings.map((sailing) => `  ${sailing.departs.padStart(5)}  ${sailing.from} → ${sailing.to}${sailing.note ? `  (${sailing.note})` : ''}`),
  ].join('\n')).join('\n\n')
}

module.exports = { renderDays }
