/** The most the tour manager may commit in one payment without a yes from the chair or the treasurer. */
export const LIMIT = 1500

/** The budget lines still to pay whose amount is over the limit. */
export function overLimit(lines) {
  return lines.filter((line) => line.status === 'to pay' && line.amount > LIMIT)
}
