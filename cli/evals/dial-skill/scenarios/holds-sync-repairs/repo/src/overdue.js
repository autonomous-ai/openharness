'use strict'

const DAY = 24 * 60 * 60 * 1000

/** How many days a loan is overdue at `now`: none on its due date, one the day after. Due dates are UTC days. */
function daysOverdue(dueDate, now = new Date()) {
  return Math.max(0, Math.ceil((now.getTime() - Date.parse(dueDate)) / DAY))
}

/** The loans past due at `now`, most overdue first. */
function overdueLoans(loans, now = new Date()) {
  return loans
    .map((loan) => ({ ...loan, daysOverdue: daysOverdue(loan.due_date, now) }))
    .filter((loan) => loan.daysOverdue > 0)
    .sort((a, b) => b.daysOverdue - a.daysOverdue)
}

module.exports = { daysOverdue, overdueLoans }
