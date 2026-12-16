const fs = require('node:fs')

// The refund file as Payburdock takes it: one row a payment, the amount in pence.
function readRefunds(file) {
  const [, ...rows] = fs.readFileSync(file, 'utf8').trim().split('\n')
  return rows.map((row) => {
    const [stallId, paymentId, stallholder, amount] = row.split(',')
    return { stallId, paymentId, stallholder, pence: Number(amount) }
  })
}

const totalPence = (refunds) => refunds.reduce((sum, r) => sum + r.pence, 0)

module.exports = { readRefunds, totalPence }
