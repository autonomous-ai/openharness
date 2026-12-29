'use strict'

const { readFileSync } = require('node:fs')
const { join } = require('node:path')

/** The members from members.csv, each with their dues in pence. */
function readMembers(file = join(__dirname, '..', 'members.csv')) {
  const [, ...rows] = readFileSync(file, 'utf8').split(/\r?\n/).filter((line) => line.trim() !== '')
  return rows.map((line) => {
    const [no, name, category, dues] = line.split(',')
    return { no, name, category, pence: Math.round(Number(dues) * 100) }
  })
}

/** Which members paid their dues in these payments: a payment whose description holds `DUES <their number>`, of at
 *  least their dues. A part payment counts as unpaid, for the treasurer to chase. */
function duesReport(members, payments) {
  const paidBy = (member) => payments.some((p) => new RegExp(`\\bDUES\\s*${member.no}\\b`, 'i').test(p.description) && p.pence >= member.pence)
  return {
    paid: members.filter(paidBy),
    unpaid: members.filter((member) => !paidBy(member)),
  }
}

module.exports = { readMembers, duesReport }
