const pricing = require('../config/pricing.json')

// Inkgavel's cost for one copy, then the co-op's markup on top, in whole pence.
function quotePence({ size, sheets, binding, copies }) {
  const perCopy = pricing.paper_pence_per_sheet[size] * sheets + pricing.binding_pence[binding]
  return Math.round(perCopy * copies * (1 + pricing.markup_percent / 100))
}

module.exports = { pricing, quotePence }
