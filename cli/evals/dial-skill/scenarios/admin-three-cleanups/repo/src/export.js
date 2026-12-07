import { COLUMNS, HEADERS } from './columns.js'
import { csvLine } from './util.js'

// The members CSV support downloads, and the nightly Rowmallow sheet starts from. Members who left (status
// "closed") are not in it.
export function membersCsv(members) {
  const rows = members
    .filter((member) => member.status !== 'closed')
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((member) => csvLine(COLUMNS.map(({ value }) => value(member))))
  return `${[csvLine(HEADERS), ...rows].join('\n')}\n`
}
