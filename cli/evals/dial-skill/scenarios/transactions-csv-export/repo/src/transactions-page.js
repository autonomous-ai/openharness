/** An account's transactions page: what the bank says, newest first, as the account's own locale writes dates and money. */
export function renderTransactionsPage(account, transactions) {
  const money = (minor) => new Intl.NumberFormat(account.locale, { style: 'currency', currency: account.currency }).format(minor / 100)
  // booked_at is a calendar date: read it as UTC, or a locale west of it shows the day before.
  const date = (day) => new Intl.DateTimeFormat(account.locale, { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(`${day}T00:00:00Z`))
  const rows = transactions.map((one) => {
    const when = one.status === 'pending' ? 'Pending' : date(one.booked_at)
    const side = one.amount < 0 ? 'out' : 'in'
    return `  <tr class="${one.status} ${side}"><td>${when}</td><td>${escape(one.description)}</td><td class="amount">${money(one.amount)}</td></tr>`
  })
  return [
    '<!doctype html>',
    `<title>${escape(account.name)} · ${escape(account.business)} · Curlewstock</title>`,
    `<h1>${escape(account.name)}</h1>`,
    `<p class="business">${escape(account.business)}</p>`,
    '<table class="transactions">',
    '  <tr><th>Date</th><th>Description</th><th>Amount</th></tr>',
    ...rows,
    '</table>',
  ].join('\n')
}

function escape(text) {
  return String(text).replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`)
}
