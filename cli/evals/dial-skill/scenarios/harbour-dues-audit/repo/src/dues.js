/** LOA as billed: rounded up to the next 0.1 m, never below the minimum (rates policy, section 1). */
function billedLength(loa, rates) {
  return Math.max(rates.minimum_loa_m, Math.ceil(Math.round(loa * 100) / 10) / 10)
}

/** A schedule entry's dues for the year, in pence. */
function duesOf(entry, rates) {
  const table = rates.tables[entry.table]
  if (!table) throw new Error(`${entry.berth}: no rate table "${entry.table}"`)
  const berth = Math.round(billedLength(entry.loa_m, rates) * table.per_metre_pence)
  const power = entry.shore_power ? rates.shore_power_pence : 0
  const discount = entry.concession ? Math.round(berth * rates.concessions[entry.concession].discount) : 0
  return { berth, power, discount, total: berth + power - discount }
}

module.exports = { billedLength, duesOf }
