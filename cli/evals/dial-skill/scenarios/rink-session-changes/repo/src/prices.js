const { readPrices } = require('./sessions')

const LABELS = {
  standard: 'Public skate', toddler: 'Parent and toddler', disco: 'Disco skate',
  adult: 'Adult', child: 'Child (3 to 15)', concession: 'Concession', family: 'Family (2 adults, 2 children)',
  adult_with_toddler: 'Adult with toddler', extra_toddler: 'Each extra toddler',
}

const formatPrice = (pence) => `£${(pence / 100).toFixed(2)}`

/** The price board's lines: each band, then skate hire. */
function priceList(prices) {
  const lines = [`Prices from ${prices.from}`]
  for (const [band, list] of Object.entries(prices.bands)) {
    lines.push(LABELS[band] ?? band)
    for (const [who, pence] of Object.entries(list)) lines.push(`  ${(LABELS[who] ?? who).padEnd(32)}${formatPrice(pence)}`)
  }
  lines.push(`Skate hire${' '.repeat(24)}${formatPrice(prices.skate_hire)}`)
  return lines
}

if (require.main === module) for (const line of priceList(readPrices())) console.log(line)

module.exports = { formatPrice, priceList }
