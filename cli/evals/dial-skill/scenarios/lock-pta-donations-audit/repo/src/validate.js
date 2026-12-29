// What the donor typed, checked before we send it. Each returns the cleaned value, or null when it is not one.
function validatePostcode(text) {
  const postcode = text.trim()
  return /^[A-Z]{1,2}\d[A-Z\d]? \d[A-Z]{2}$/.test(postcode) ? postcode : null
}

function validateEmail(text) {
  const email = text.trim()
  return /^[\w.-]+@[\w-]+(\.[\w-]+)+$/.test(email) ? email : null
}

// Pence, from what the donor typed in pounds.
function parseAmount(text) {
  const pounds = Number(text.trim())
  return Number.isFinite(pounds) && pounds > 0 ? Math.round(pounds * 100) : null
}

module.exports = { validatePostcode, validateEmail, parseAmount }
