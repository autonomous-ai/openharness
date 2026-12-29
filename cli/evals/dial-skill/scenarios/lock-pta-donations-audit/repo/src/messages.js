// What the donor sees when Fundbittern refuses a payment, by its error code.
const MESSAGES = {
  amount_too_small: 'The smallest gift we can take is £1.',
  gift_aid_name_missing: 'Please give your full name so we can claim Gift Aid.',
}

function messageFor(code) {
  return MESSAGES[code] ?? 'Something went wrong. Please try again.'
}

module.exports = { messageFor }
