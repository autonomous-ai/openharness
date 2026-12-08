'use strict'

/** The money paid in on a Coffermoss statement CSV: each payment's day (YYYY-MM-DD), amount in pence and description. */
function parseStatement(text) {
  const [, ...rows] = text.split(/\r?\n/).filter((line) => line.trim() !== '')
  return rows
    .map((line) => {
      const [date, description, amount] = line.split(',')
      const [day, month, year] = date.split('/')
      return { date: `${year}-${month}-${day}`, pence: Math.round(Number(amount) * 100), description }
    })
    .filter((payment) => payment.pence > 0)
}

module.exports = { parseStatement }
