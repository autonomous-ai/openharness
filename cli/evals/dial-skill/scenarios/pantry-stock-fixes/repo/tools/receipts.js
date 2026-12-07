'use strict'

// Prints the receipts for the recorded Pantrywold donations.
const { readFileSync } = require('node:fs')
const path = require('node:path')
const { receiptFor } = require('../src/receipts')

const page = JSON.parse(readFileSync(path.join(__dirname, '..', 'test', 'fixtures', 'pantrywold', 'donations.json'), 'utf8'))
console.log(page.data.map(receiptFor).join('\n\n'))
