export function formatAmount(cents) {
  return `$${cents / 100}`
}

const ARRIVES = {
  standard: 'in 2 business days',
  instant: 'within 30 minutes',
}

export function payoutReceipt({ seller, amountCents, method }) {
  return [
    `Hi ${seller.name},`,
    '',
    `Your payout of ${formatAmount(amountCents)} is on its way and should reach your bank ${ARRIVES[method]}.`,
    '',
    'Pebblestitch seller support: https://pebblestitch.com/help/payouts',
  ].join('\n')
}
