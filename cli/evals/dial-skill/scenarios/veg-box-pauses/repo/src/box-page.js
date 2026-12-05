/** The subscriber's box page. */
const PLANS = { small: 'Small box', medium: 'Medium box', large: 'Large box' }
const STATUS = {
  scheduled: 'On its way',
  paused: 'Paused',
  locked: 'Packed, too late to change',
  delivered: 'Delivered',
}

export const PLAN_NAMES = Object.keys(PLANS)

export function renderBoxPage(box, deliveries) {
  return [
    '<!doctype html>',
    `<title>Your box · Turnip Croft</title>`,
    `<h1>${PLANS[box.plan] ?? escape(box.plan)} for ${escape(box.household)}</h1>`,
    '<ul class="deliveries">',
    ...deliveries.map((delivery) => `  <li data-delivery="${delivery.id}">${day(delivery.delivers_at)} <span>${STATUS[delivery.status] ?? escape(delivery.status)}</span></li>`),
    '</ul>',
    planForm(box),
  ].join('\n')
}

function day(iso) {
  return new Date(iso).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Europe/London' })
}

function planForm(box) {
  const options = PLAN_NAMES.map((plan) => `<option value="${plan}"${plan === box.plan ? ' selected' : ''}>${PLANS[plan]}</option>`)
  return `<form method="post" action="/boxes/${box.ref}/plan"><select name="plan">${options.join('')}</select><button>Change box</button></form>`
}

function escape(text) {
  return String(text).replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`)
}
