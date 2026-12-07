'use strict'

// A licence runs through its expiry date; from the next day a record under it may no longer be shown.
function expiredRecords(records, register, today) {
  const byId = new Map(register.map((row) => [row.rights_id, row]))
  return records
    .filter((record) => record.published)
    .map((record) => ({ record, rights: byId.get(record.rights) }))
    .filter(({ rights }) => rights && rights.expires && rights.expires < today)
}

function unknownRights(records, register) {
  const ids = new Set(register.map((row) => row.rights_id))
  return records.filter((record) => record.published && !ids.has(record.rights))
}

module.exports = { expiredRecords, unknownRights }
