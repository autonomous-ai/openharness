const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

// In whole basis points and pounds, so a rent that lands on 50p rounds up every time, never by a float's whim.
function newRent(currentPounds, percent) {
  const basisPoints = Math.round(percent * 100)
  return Math.floor((currentPounds * (10_000 + basisPoints) + 5_000) / 10_000)
}

function formatPounds(pounds) {
  return `£${pounds.toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

// 2027-03-01 → 1 March 2027, as the letters write a date.
function formatDate(iso) {
  const [year, month, day] = iso.split('-').map(Number)
  return `${day} ${MONTHS[month - 1]} ${year}`
}

function fill(template, values) {
  return template.replace(/\{\{(\w+)\}\}/g, (all, name) => (name in values ? String(values[name]) : all))
}

module.exports = { newRent, formatPounds, formatDate, fill }
