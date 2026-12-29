const { price, windowLabel } = require('./plans')

function escape(text) {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function planItem(plan) {
  const hours = plan.kind === 'windowed' && plan.window ? `<p class="hours">Climb ${escape(windowLabel(plan.window))}</p>` : ''
  return `  <li class="plan" id="plan-${plan.id}">
    <h2>${escape(plan.name)}</h2>
    <p class="price">${price(plan.monthly_pence)} a month</p>
    ${hours}
  </li>`
}

function membershipPage(config) {
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Memberships - Crux Holt Climbing</title></head>
<body>
<h1>Memberships</h1>
<ul class="plans">
${config.plans.map(planItem).join('\n')}
</ul>
</body>
</html>
`
}

module.exports = { membershipPage }
