import assert from 'node:assert/strict'
import { test } from 'node:test'
import { render, tapeTable } from '../src/page.js'

const tape = { id: 'a-01', speaker: 'Nan Cuthill', year: 1964, place: 'Low Mill', minutes: 40, transcript: 'paper', rights: 'open', note: 'Songs' }

test("a family's tape has its line and no note", () => {
  assert.match(tapeTable({ tapes: [tape] }), /<td>Songs<\/td>/)
  assert.doesNotMatch(tapeTable({ tapes: [{ ...tape, rights: 'family' }] }), /Songs/)
})

test('a page has its headings, links and lists', () => {
  assert.equal(render('# Hello\n\nSee [us](/visit)\nsoon.\n\n- one\n- two'), '<h1>Hello</h1>\n<p>See <a href="/visit">us</a> soon.</p>\n<ul>\n<li>one</li>\n<li>two</li>\n</ul>\n')
})
