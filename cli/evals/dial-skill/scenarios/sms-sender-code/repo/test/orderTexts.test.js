const assert = require('node:assert/strict')
const { test } = require('node:test')
const { orderText, sendOrderText } = require('../src/orderTexts')

const order = { number: 'BF-20417', phone: '+447400118922', trackingUrl: 'https://bramblefold.io/track/BF-20417' }

test('a shipped text names the order and its tracking link', () => {
  const text = orderText('shipped', order, { enabled: true, sender: null })
  assert.equal(text.to, order.phone)
  assert.equal(text.body, 'Bramblefold: order BF-20417 is on its way. Track it: https://bramblefold.io/track/BF-20417')
})

test('with no sender set, the text goes out from the shared pool', () => {
  assert.equal('from' in orderText('delivered', order, { enabled: true, sender: null }), false)
})

test('a sender set in config is the from of every text', () => {
  assert.equal(orderText('delivered', order, { enabled: true, sender: 'SHOPNAME' }).from, 'SHOPNAME')
})

test('nothing is sent when texts are off or the order has no phone', async () => {
  const sent = []
  const send = async (message) => sent.push(message)
  assert.equal(await sendOrderText('shipped', order, { config: { enabled: false, sender: null }, send }), null)
  assert.equal(await sendOrderText('shipped', { ...order, phone: '' }, { config: { enabled: true, sender: null }, send }), null)
  assert.deepEqual(sent, [])
})

test('an unknown event is refused', () => {
  assert.throws(() => orderText('refunded', order), /no order text/)
})
