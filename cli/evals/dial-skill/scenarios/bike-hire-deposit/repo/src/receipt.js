// The lines of a hire's receipt, as the desk prints it.
export function receiptLines({ bike, hours, returnBy, amount, hold }) {
  const pounds = (pence) => `£${(pence / 100).toFixed(2)}`
  return [
    `${bike.name}, ${hours} hour${hours === 1 ? '' : 's'}: ${pounds(amount)}`,
    `Held until the bike is back: ${pounds(hold)}`,
    `Return by ${returnBy}`,
  ]
}
