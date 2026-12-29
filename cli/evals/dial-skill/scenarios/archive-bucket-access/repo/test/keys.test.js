const assert = require('node:assert/strict')
const { test } = require('node:test')
const { folderOf, keysOf } = require('../src/keys')

const gala = { reel: 'SG-001', title: 'Harbour gala', year: 1962, scans: 3 }

test("a reel's folder is its year, number and title", () => {
  assert.equal(folderOf(gala), 'reels/1962-sg-001-harbour-gala')
  assert.equal(folderOf({ ...gala, title: "Wedding, St Mungo's" }), 'reels/1962-sg-001-wedding-st-mungo-s')
})

test("a reel's scans are numbered from 1", () => {
  assert.deepEqual(keysOf(gala), ['reels/1962-sg-001-harbour-gala/0001.tif', 'reels/1962-sg-001-harbour-gala/0002.tif', 'reels/1962-sg-001-harbour-gala/0003.tif'])
})
