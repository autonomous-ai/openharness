import { readFileSync } from 'node:fs'

export function loadPayoutConfig(file = new URL('../config/payouts.json', import.meta.url)) {
  return JSON.parse(readFileSync(file, 'utf8'))
}

/** Sellers whose balance reached the minimum, each with the payout to create. */
export function duePayouts(sellers, config) {
  return sellers
    .filter((seller) => seller.balanceCents >= config.minimumCents)
    .map((seller) => ({
      seller,
      destination: seller.dunlinpayAccount,
      amountCents: seller.balanceCents,
      currency: config.currency,
      method: config.method,
    }))
}

/** Creates each due payout; the run date in the key makes a rerun of the same day's job pay nobody twice. */
export async function runPayouts(sellers, { client, config = loadPayoutConfig(), runDate }) {
  const created = []
  for (const payout of duePayouts(sellers, config)) {
    const result = await client.createPayout(payout, `payout-${payout.seller.id}-${runDate}`)
    created.push({ ...payout, id: result.id, arrivalDate: result.arrival_date })
  }
  return created
}
