import assert from 'node:assert/strict'
import { test } from 'node:test'
import { clothPage } from '../src/pages/cloth.js'
import { leatherPage } from '../src/pages/leather.js'
import { paperPage } from '../src/pages/paper.js'
import { threadPage } from '../src/pages/thread.js'
import { toolsPage } from '../src/pages/tools.js'

test('a cloth has its lengths, each with its price', () => {
  assert.match(clothPage([{ code: 'A', name: 'Linen', width: 140, price: 18.6, step: 1 }]), /1 m £18\.60, 2 m £37\.20/)
})

test('a paper has its sheet, weight and grain', () => {
  assert.match(paperPage([{ code: 'A', name: 'Text', size: 'Demy', grams: 100, grain: 'long grain', price: 0.85 }]), /<td>Demy<\/td><td>100 g<\/td><td>long grain<\/td><td>£0\.85<\/td>/)
})

test('a skin has its size and price', () => {
  assert.match(leatherPage([{ code: 'A', name: 'Goat', sqft: 7, price: 51.5 }]), /7 sq ft.*£51\.50/)
})

test('a thread has its name and its reel', () => {
  assert.match(threadPage([{ code: 'A', name: 'Linen no. 18', mm: 0.56, reel: 50, price: 5.6 }]), /Linen no\. 18.*50 m/)
})

test('a tool with none left is back soon', () => {
  assert.match(toolsPage([{ code: 'A', name: 'Awl', price: 7.4, stock: 0 }]), /Back soon/)
})
