const PAYMENTS_URL = 'https://api.fundbittern.io/v2/payments'

// The request for one payment, as docs/fundbittern-api.md describes it. `attempt` is made when the form loads.
function buildRequest(form, attempt) {
  return {
    url: PAYMENTS_URL,
    timeoutMs: 3000,
    headers: { 'Content-Type': 'application/json' },
    body: {
      amount: form.amountPence,
      currency: 'GBP',
      gift_aid: form.giftAid === true,
      donor: { email: form.email, postcode: form.postcode },
    },
  }
}

module.exports = { PAYMENTS_URL, buildRequest }
