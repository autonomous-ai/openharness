'use strict'

const loans = require('../data/loans.json')
const { overdueLoans } = require('../src/overdue')

for (const loan of overdueLoans(loans.loans)) {
  console.log(`${String(loan.daysOverdue).padStart(3)}d  ${loan.title.padEnd(40)} card …${loan.card.slice(-4)}  due ${loan.due_date}`)
}
