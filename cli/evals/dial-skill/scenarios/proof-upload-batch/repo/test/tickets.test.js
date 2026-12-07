'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { sheetsFor, ticketFor } = require('../src/tickets')

test('pulls whole sheets when the quantity fills them', () => {
  assert.equal(sheetsFor(240, 24), 10)
  assert.equal(sheetsFor(30, 1), 30)
})

// Job 1043 came off the press 10 cards short: 250 cards at 24 up need an 11th sheet.
test('pulls a sheet for a part-filled last sheet', () => {
  assert.equal(sheetsFor(250, 24), 11)
})

test('puts the stock and the sheets on the ticket', () => {
  const ticket = ticketFor({ orderNo: '1042', customer: 'Ollerton Running Club', product: 'postcards', quantity: 150, due: '2026-12-10' })
  assert.equal(ticket.stock, '350gsm uncoated')
  assert.equal(ticket.perSheet, 8)
  assert.equal(ticket.sheets, 19)
})
