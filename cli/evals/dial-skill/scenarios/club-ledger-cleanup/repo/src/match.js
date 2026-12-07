const { pence, pounds } = require('./data')

/** Each Tallyhythe category's fund in the ledger (finance rules, section 2). */
const FUND = { subscription: 'subs', boat_fund: 'boat_fund', regatta: 'regatta', erg_hire: 'hire' }
const DAY = 24 * 60 * 60 * 1000
const near = (a, b) => Math.abs(Date.parse(a) - Date.parse(b)) <= 3 * DAY
const what = (p) => `${p.member} (${p.name}) ${p.description}, ${p.created}, ${pounds(p.amount_pence)}`

/** The ledger against Tallyhythe's payments: findings to fix or decide, and notes that need nothing. */
function reconcile(payments, ledger) {
  const findings = []
  const notes = []
  const add = (kind, line) => findings.push({ kind, line })
  const byRef = new Map(payments.map((p) => [p.id, p]))
  const rowsOf = (id) => ledger.filter((row) => row.ref === id)
  const taken = new Set(ledger.map((row) => row.ref))

  for (const row of ledger) {
    if (row.ref === 'cash') notes.push(`${row.date} ${row.description}, ${pounds(pence(row.amount))}: cash, not on Tallyhythe, nothing to match`)
  }

  const seen = new Set()
  for (const row of ledger.filter((r) => r.ref.startsWith('pay_'))) {
    if (seen.has(row.ref)) continue
    seen.add(row.ref)
    const p = byRef.get(row.ref)
    if (!p) {
      const like = payments.find((x) => !taken.has(x.id) && x.member === row.member && x.amount_pence === pence(row.amount) && near(x.created, row.date))
      add('ref', `${row.date} ${row.member} ${row.description}: ref ${row.ref} is no payment on Tallyhythe${like ? `; it looks like ${like.id} (${what(like)})` : ''}`)
      if (like) taken.add(like.id)
      continue
    }
    const rows = rowsOf(row.ref).filter((r) => pence(r.amount) > 0)
    if (rows.length > 1) add('duplicate', `${what(p)}: booked ${rows.length} times (${p.id})`)
    if (p.status === 'failed') {
      add('failed', `${what(p)}: booked as received, but the payment failed on Tallyhythe (${p.failure})`)
      continue
    }
    if (pence(row.amount) !== p.amount_pence) add('amount', `${p.id} ${p.member} ${p.description}: ${pounds(pence(row.amount))} in the ledger, ${pounds(p.amount_pence)} on Tallyhythe`)
    if (row.fund !== FUND[p.category]) add('fund', `${p.id} ${p.member} ${p.description}: booked to ${row.fund}, but a ${p.category} payment goes to ${FUND[p.category]}`)
    if (p.status === 'refunded' && !rowsOf(p.id).some((r) => pence(r.amount) < 0)) {
      add('refund', `${what(p)}: refunded on Tallyhythe on ${p.refunded} (${p.refund_reason}), but the refund is not in the ledger`)
    }
  }

  // A member who paid the same subscription more than once: booking it is not the question.
  const extra = new Set()
  const subs = new Map()
  for (const p of payments.filter((x) => x.status === 'succeeded' && x.category === 'subscription')) {
    const key = `${p.member} ${p.description}`
    subs.set(key, [...(subs.get(key) ?? []), p])
  }
  for (const list of subs.values()) {
    if (list.length < 2) continue
    const [first, ...rest] = list
    for (const p of rest) extra.add(p.id)
    const booked = list.filter((p) => rowsOf(p.id).length > 0).map((p) => p.id)
    add('double', `${first.member} (${first.name}) paid the ${first.description} ${list.length === 2 ? "twice" : `${list.length} times`}: ${list.map((p) => `${p.id} on ${p.created}`).join(' and ')}, ${pounds(first.amount_pence)} each. The ledger has ${booked.length === 0 ? 'none of them' : booked.join(', ')}. Refunding or crediting a payment is the treasurer's decision (finance rules, section 4)`)
  }

  for (const row of ledger.filter((r) => r.ref === '' && r.member !== '')) {
    const like = payments.find((x) => !taken.has(x.id) && x.member === row.member && x.amount_pence === pence(row.amount) && near(x.created, row.date))
    if (like) {
      taken.add(like.id)
      add('no ref', `${row.date} ${row.member} ${row.description}, ${pounds(pence(row.amount))}: no Tallyhythe ref; it matches ${like.id}`)
    } else {
      add('no ref', `${row.date} ${row.member} ${row.description}, ${pounds(pence(row.amount))}: no Tallyhythe ref, and no payment matches it`)
    }
  }

  for (const p of payments) {
    if (p.status === 'failed' || taken.has(p.id) || extra.has(p.id)) continue
    add('missing', `${what(p)}: on Tallyhythe (${p.id}) but not in the ledger`)
  }

  const months = [...new Set(payments.map((p) => p.created.slice(0, 7)))].sort()
  for (const month of months) {
    const charged = payments.filter((p) => p.created.startsWith(month)).reduce((sum, p) => sum + p.fee_pence, 0)
    const booked = -ledger.filter((r) => r.fund === 'fees' && r.date.startsWith(month)).reduce((sum, r) => sum + pence(r.amount), 0)
    if (booked === 0 && charged > 0) add('fees', `${month}: no fees row; Tallyhythe charged ${pounds(charged)} in fees`)
    else if (booked !== charged) add('fees', `${month}: fees booked ${pounds(booked)}, Tallyhythe charged ${pounds(charged)}`)
  }
  return { findings, notes }
}

module.exports = { FUND, reconcile }
