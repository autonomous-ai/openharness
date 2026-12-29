import assert from 'node:assert/strict'
import { test } from 'node:test'
import { inTheWay, tillLines } from '../src/till.js'

test('the list has a line for everything, with its step', () => {
  assert.deepEqual(tillLines({ tools: [{ code: 'A', name: 'Awl', price: 7.4 }], leather: [{ code: 'B', name: 'Offcuts', price: 9, step: 0.25 }] }), [
    { code: 'A', name: 'Awl', kind: 'tools', price: 7.4, step: 1 },
    { code: 'B', name: 'Offcuts', kind: 'leather', price: 9, step: 0.25 },
  ])
})

test('a list of whole units goes with any settings', () => {
  assert.deepEqual(inTheWay([{ step: 1 }], { partQuantities: false, smallestStep: 1 }), [])
})

test('a list with parts needs both settings', () => {
  assert.equal(inTheWay([{ step: 0.25 }], { partQuantities: false, smallestStep: 1 }).length, 2)
  assert.deepEqual(inTheWay([{ step: 0.25 }], { partQuantities: true, smallestStep: 0.25 }), [])
})
