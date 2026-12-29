import { formatDate, parseDate, yesNo } from './util.js'

// The members CSV, column by column, in order. The export writes these headers, and the nightly Rowmallow sheet is
// built from them (scripts/import-to-rowmallow.js), so this list is the one place a column is named.
export const COLUMNS = [
  { header: 'mbr_id', value: (m) => m.id },
  { header: 'fname', value: (m) => m.firstName },
  { header: 'lname', value: (m) => m.lastName },
  { header: 'eml', value: (m) => m.email },
  { header: 'ph', value: (m) => m.phone },
  { header: 'dob', value: (m) => formatDate(parseDate(m.dateOfBirth)) },
  { header: 'gym', value: (m) => m.homeGym },
  { header: 'pln', value: (m) => m.plan },
  { header: 'jnd', value: (m) => formatDate(parseDate(m.joinedOn)) },
  { header: 'exp_dt', value: (m) => formatDate(parseDate(m.endsOn)) },
  { header: 'wvr', value: (m) => yesNo(m.waiverSigned) },
  { header: 'last_chk', value: (m) => formatDate(parseDate(m.lastCheckInAt)) },
]

export const HEADERS = COLUMNS.map(({ header }) => header)
