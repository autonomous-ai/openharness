'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { toHtml, toText } = require('../src/markdown')

test('turns headings, lists and bold into HTML', () => {
  assert.equal(toHtml('## Bins\n\n- **Black** bins: Tuesday'), '<h2>Bins</h2>\n<ul><li><strong>Black</strong> bins: Tuesday</li></ul>')
})

test('keeps a link in the HTML', () => {
  assert.equal(toHtml('Use the [repairs form](https://tenantsmere.com/repairs).'), '<p>Use the <a href="https://tenantsmere.com/repairs">repairs form</a>.</p>')
})

test('underlines a heading in the text version', () => {
  assert.equal(toText('# December\n\nHello'), 'December\n========\n\nHello')
})

// Members whose email app shows only the plain text could not open November's links.
test("keeps a link's address in the text version", () => {
  assert.equal(toText('Read [the minutes](https://tenantsmere.com/minutes/2025-agm).'), 'Read the minutes (https://tenantsmere.com/minutes/2025-agm).', 'the text version has no address for the link')
  assert.equal(toText('- [Report a repair](https://tenantsmere.com/repairs)'), '- Report a repair (https://tenantsmere.com/repairs)', 'the text version has no address for the link')
})
