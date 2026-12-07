const COLUMNS = ['name', 'seat', 'tier', 'paid_gbp', 'notes']

// Members' complimentary seats are in the list too, at 0.00, so the hall plan has every seat.
function ticketRows(holders) {
  return holders.map((holder) => ({
    name: holder.name,
    seat: holder.seat,
    tier: holder.tier,
    paid_gbp: (holder.paid_pence / 100).toFixed(2),
    notes: holder.notes ?? '',
  }))
}

module.exports = { COLUMNS, ticketRows }
