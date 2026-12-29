'use strict'

// The booking page's one endpoint: quotes the booking and answers with Hirepintle's payment link.
const { paymentLink } = require('../src/hirepintle')
const { quote } = require('../src/price')

module.exports = async (req, res) => {
  const { room, start, end, name, email } = req.body ?? {}
  try {
    const q = quote(room, start, end)
    res.status(200).json({ ...q, pay: await paymentLink(q, { name, email }) })
  } catch (error) {
    res.status(400).json({ error: error.message })
  }
}
