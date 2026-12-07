const test = require('node:test')
const assert = require('node:assert/strict')
const { loadSociety, pounds, renewalPage } = require('../src/renewals')

const society = loadSociety()
const page = renewalPage(society)

test('the page lists every fee band with its fee', () => {
  for (const fee of society.fees) {
    assert.ok(page.includes(fee.band), fee.band)
    assert.ok(page.includes(pounds(fee.pence)), fee.band)
  }
})

test('each fee band has a pay button to its Spadepenny pay link', () => {
  for (const fee of society.fees) assert.ok(page.includes(`href="https://pay.spadepenny.com/mulchgate/${fee.link}"`), fee.band)
})

test('the page gives the renewal window', () => {
  assert.match(page, /<p class="window">[^<]+<\/p>/)
})

test('the page says how plots are offered from the waiting list', () => {
  assert.match(page, /<p class="waiting-list">[^<]+<\/p>/)
})
