// An amount in pence, as the appeal page shows it.
function formatAmount(pence) {
  return `£${pence / 100}`
}

module.exports = { formatAmount }
