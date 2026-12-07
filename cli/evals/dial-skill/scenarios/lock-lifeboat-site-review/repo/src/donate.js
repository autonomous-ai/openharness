const DONATIONS_URL = 'https://api.pledgecoble.com/v1/donations'

// What the donate form posts, as Pledgecoble's donations API takes it (docs/pledgecoble-api.md).
function buildDonation(form) {
  const donation = {
    amount: Math.round(Number(form.amount) * 10),
    currency: 'gbp',
    gift_aid: form.giftAid ?? true,
    donor: { name: form.name, email: form.email },
    campaign: 'winter-appeal',
  }
  console.log('donation', donation.amount, donation.donor.email)
  return donation
}

module.exports = { DONATIONS_URL, buildDonation }
