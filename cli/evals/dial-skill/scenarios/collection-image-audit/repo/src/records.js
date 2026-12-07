'use strict'

const { readFileSync } = require('node:fs')
const path = require('node:path')
const { parseCsv } = require('./csv')

const DATA = path.join(__dirname, '..', 'data')

function loadRecords(file = path.join(DATA, 'records.json')) {
  return JSON.parse(readFileSync(file, 'utf8'))
}

function loadRegister(file = path.join(DATA, 'rights-register.csv')) {
  return parseCsv(readFileSync(file, 'utf8'))
}

const published = (records) => records.filter((record) => record.published)

module.exports = { loadRecords, loadRegister, published }
