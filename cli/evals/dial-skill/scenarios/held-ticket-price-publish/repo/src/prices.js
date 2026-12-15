// A performance's price for a ticket type, matinees cheaper by the show's matinee discount.
function pricePence(show, type, performance) {
  const base = show.prices_pence[type]
  const matinee = Number(performance.slice(11, 13)) < 17
  return matinee ? base - show.matinee_off_pence : base
}

module.exports = { pricePence }
