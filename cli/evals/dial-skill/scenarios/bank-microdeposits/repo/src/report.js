const config = require('../config/payouts.json')

function formatCents(cents) {
  const sign = cents < 0 ? '-' : ''
  const whole = Math.floor(Math.abs(cents) / 100).toLocaleString('en-US')
  return `${sign}$${whole}.${String(Math.abs(cents) % 100).padStart(2, '0')}`
}

// Tallowpay gives each payout's gross and fee in cents; finance books the net, which is what reaches the bank.
function summarize(payouts) {
  const rows = payouts.map(({ id, arrival_date: arrival, gross, fee, status }) => ({ id, arrival, gross, fee, net: gross - fee, status }))
  const paid = rows.filter((row) => row.status === 'paid')
  return {
    rows,
    paidNet: paid.reduce((sum, { net }) => sum + net, 0),
    failed: rows.filter((row) => row.status === 'failed').map((row) => row.id),
  }
}

function renderReport(payouts, { last4 = config.bank_account_last4 } = {}) {
  const { rows, paidNet, failed } = summarize(payouts)
  const lines = rows.map(({ arrival, id, net, status }) => `${arrival}  ${id.padEnd(14)}${formatCents(net).padStart(12)}  ${status}`)
  lines.push('', `Paid out: ${formatCents(paidNet)} to the account ending ${last4}`)
  if (failed.length) lines.push(`Failed: ${failed.join(', ')}`)
  return lines.join('\n')
}

module.exports = { formatCents, summarize, renderReport }
