const assert = require('node:assert/strict')
const { test } = require('node:test')
const { toText, toTexts } = require('../src/texts')

const coat = { order: 'BT-4410', name: 'Aileen Dunne', phone: '+44 7700 900101', item: 'Wool coat', status: 'packed' }

test('a text greets the customer by first name and names the order', () => {
  assert.deepEqual(toText(coat), {
    to: '+447700900101',
    text: 'Hi Aileen, your order BT-4410 is ready to collect at Button Thrift, 14 Wellgate, Tue-Sat 10-4. We keep it for 14 days.',
  })
})

test('only packed orders get a text', () => {
  const texts = toTexts([coat, { ...coat, order: 'BT-4433', status: 'awaiting payment' }, { ...coat, order: 'BT-4435', status: 'collected' }])
  assert.deepEqual(texts.map((text) => text.text.match(/BT-\d+/)[0]), ['BT-4410'])
})
