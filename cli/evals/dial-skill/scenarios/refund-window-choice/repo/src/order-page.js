/** The customer's order page. */
const STATUS = {
  paid: 'Paid, not shipped yet',
  shipped: 'On its way',
  delivered: 'Delivered',
  cancelled: 'Cancelled',
  refund_pending: 'Refund on its way',
}

export function renderOrderPage(order) {
  const money = (cents) => new Intl.NumberFormat('en-US', { style: 'currency', currency: order.currency }).format(cents / 100)
  const delivered = order.deliveredAt ? ` on ${new Date(order.deliveredAt).toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' })}` : ''
  const actions = []
  // Rillstock cancels an order only until it ships.
  if (order.status === 'paid') actions.push(button(order, 'cancel', 'Cancel order'))
  return [
    '<!doctype html>',
    `<title>Order ${order.ref} · Tansy Forge</title>`,
    `<h1>Order ${order.ref}</h1>`,
    `<p class="status">${STATUS[order.status] ?? escape(order.status)}${delivered}</p>`,
    '<ul class="items">',
    ...order.items.map((item) => `  <li>${item.quantity} × ${escape(item.name)} <span>${money(item.price * item.quantity)}</span></li>`),
    '</ul>',
    `<p class="total">Total ${money(order.total)}</p>`,
    ...actions,
  ].join('\n')
}

function button(order, action, label) {
  return `<form method="post" action="/orders/${order.ref}/${action}"><button>${label}</button></form>`
}

function escape(text) {
  return String(text).replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`)
}
