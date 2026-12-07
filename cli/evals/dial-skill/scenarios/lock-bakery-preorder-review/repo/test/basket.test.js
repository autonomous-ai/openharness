const test = require('node:test')
const assert = require('node:assert/strict')
const { checkBasket } = require('../src/basket')

test('a basket of menu items can be ordered', () => {
  assert.deepEqual(checkBasket([{ id: 'stollen-large', quantity: 1 }, { id: 'mince-pies-6', quantity: 2 }]), [])
})

test('an item that is not on the menu is refused', () => {
  assert.deepEqual(checkBasket([{ id: 'hot-cross-buns', quantity: 1 }]), ['hot-cross-buns: not on the menu'])
})
