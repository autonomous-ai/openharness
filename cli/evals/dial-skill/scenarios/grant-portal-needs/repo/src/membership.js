/** The Friends' fees for 2027, in whole pounds (docs/membership.md). A fee that is null is not set yet. */
export const FEES = {
  yearlyFee: null,
  life: 400,
}

/** A membership's fee as the renewal page shows it. */
export function feeText(kind) {
  if (kind === 'joint') return FEES.yearlyFee === null ? 'to be confirmed' : `£${FEES.yearlyFee * 2 - 6}`
  if (!(kind in FEES)) throw new Error(`no membership ${kind}`)
  return FEES[kind] === null ? 'to be confirmed' : `£${FEES[kind]}`
}
