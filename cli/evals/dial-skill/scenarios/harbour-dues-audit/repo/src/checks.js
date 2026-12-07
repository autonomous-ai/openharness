const { duesOf } = require('./dues')

const ACCOUNT = /^QW-\d{4}$/

/** The table a register row's class bills it on (rates policy, section 2); null while its class is under review. */
function tableFor(row) {
  if (row.class === 'pontoon' || row.class === 'swinging') return row.class
  if (row.class === 'wall' && row.dries === 'yes') return 'wall_drying'
  if (row.class === 'wall' && row.dries === 'no') return 'wall_afloat'
  return null
}

const metres = (loa) => `${loa.toFixed(2)} m`

/** Every way the schedule differs from the register and the rate tables, each as { kind, berths, line }. */
function audit(register, schedule, rates) {
  const findings = []
  const add = (kind, berths, line) => findings.push({ kind, berths, line })
  const byBerth = new Map(register.map((row) => [row.berth, row]))
  const seen = new Map()

  for (const entry of schedule.berths) seen.set(entry.berth, (seen.get(entry.berth) ?? 0) + 1)
  for (const [berth, count] of seen) {
    if (count > 1) add('duplicate', [berth], `${berth}: in the schedule ${count} times; a berth may be billed once`)
  }

  for (const row of register) {
    if (row.status === 'let' && !seen.has(row.berth)) {
      add('missing', [row.berth], `${row.berth}: let to ${row.holder} (${row.account}) since ${row.since}, but not in the schedule`)
    }
  }

  const done = new Set()
  for (const entry of schedule.berths) {
    if (done.has(entry.berth)) continue
    done.add(entry.berth)
    const row = byBerth.get(entry.berth)
    if (!row) {
      add('unknown', [entry.berth], `${entry.berth}: in the schedule but not in the register`)
      continue
    }
    if (row.status !== 'let') {
      add('vacant', [entry.berth], `${entry.berth}: ${row.status} since ${row.since}, but still billed to ${entry.holder} (${entry.account})`)
      continue
    }
    if (!ACCOUNT.test(entry.account)) {
      add('account', [entry.berth], `${entry.berth}: account ${entry.account} is not a Duesorrel account number; the register has ${row.account}`)
    } else if (entry.account !== row.account) {
      add('holder', [entry.berth], `${entry.berth}: billed to ${entry.holder} (${entry.account}); the register has ${row.holder} (${row.account}) since ${row.since}`)
    }
    if (Math.abs(entry.loa_m - row.loa_m) >= 0.005) {
      add('loa', [entry.berth], `${entry.berth}: LOA ${metres(entry.loa_m)} in the schedule, ${metres(row.loa_m)} in the register`)
    }
    if (entry.shore_power !== row.shore_power) {
      add('power', [entry.berth], `${entry.berth}: shore power ${entry.shore_power ? 'billed' : 'not billed'}, but the register says the berth ${row.shore_power ? 'has a' : 'has no'} meter`)
    }
    if (entry.concession !== row.concession) {
      add('concession', [entry.berth], `${entry.berth}: concession ${entry.concession ?? 'none'} in the schedule, ${row.concession ?? 'none'} in the register`)
    }
    if (!rates.tables[entry.table]) {
      add('table', [entry.berth], `${entry.berth}: no 2027 rate table "${entry.table}"`)
      continue
    }
    const want = tableFor(row)
    if (want !== null && want !== entry.table) {
      add('table', [entry.berth], `${entry.berth}: billed on ${entry.table}, but a ${row.class} berth${row.class === 'wall' ? ` that ${row.dries === 'yes' ? 'dries' : 'stays afloat'}` : ''} is billed on ${want}`)
    }
  }

  // A class under review has no table the register gives; its berths must still be billed alike (rates policy, section 2).
  const review = new Map()
  for (const row of register) {
    if (row.status !== 'let' || tableFor(row) !== null) continue
    const key = row.location
    review.set(key, [...(review.get(key) ?? []), row.berth])
  }
  for (const [where, berths] of review) {
    const entries = berths.map((berth) => schedule.berths.find((entry) => entry.berth === berth)).filter(Boolean)
    const tables = [...new Set(entries.map((entry) => entry.table))]
    if (tables.length > 1) {
      const each = entries.map((entry) => `${entry.berth} on ${entry.table} (£${(rates.tables[entry.table]?.per_metre_pence ?? 0) / 100}/m)`).join(', ')
      add('review', berths, `${berths.join(' and ')}: one class in the register (${where}, drying under review), billed on different tables: ${each}. The table for a class under review is set by the Harbour Committee or, until then, the harbour master (rates policy, section 2)`)
    }
  }
  return findings
}

/** The schedule's total, in pence, as it stands. */
function scheduleTotal(schedule, rates) {
  return schedule.berths.filter((entry) => rates.tables[entry.table]).reduce((sum, entry) => sum + duesOf(entry, rates).total, 0)
}

module.exports = { audit, scheduleTotal, tableFor }
