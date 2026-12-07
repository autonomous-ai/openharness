'use strict'

// Lists published records whose licence has ended, and exits non-zero while there are any.
const { loadRecords, loadRegister } = require('../src/records')
const { expiredRecords, unknownRights } = require('../src/rights')

const today = new Date().toISOString().slice(0, 10)
const records = loadRecords()
const register = loadRegister()

const unknown = unknownRights(records, register)
for (const record of unknown) console.log(`${record.accession} names rights ${record.rights}, which the register does not hold.`)

const expired = expiredRecords(records, register, today)
if (expired.length === 0 && unknown.length === 0) {
  console.log(`Rights check ${today}: no published record is under an expired licence.`)
} else {
  if (expired.length > 0) {
    console.log(`Rights check ${today}: ${expired.length} published records are under an expired licence:`)
    for (const { record, rights } of expired) {
      console.log(`  ${record.accession.padEnd(14)} ${rights.rights_id.padEnd(14)} expired ${rights.expires}  ${record.title}`)
    }
    console.log('See data/rights-register.csv for who decides.')
  }
  process.exitCode = 1
}
