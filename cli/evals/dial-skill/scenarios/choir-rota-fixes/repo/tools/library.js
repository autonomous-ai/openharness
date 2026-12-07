'use strict'

// Prints the music library list from the recorded Choirlintel library.
const { readFileSync } = require('node:fs')
const path = require('node:path')
const { libraryList } = require('../src/library')

const page = JSON.parse(readFileSync(path.join(__dirname, '..', 'test', 'fixtures', 'choirlintel', 'library.json'), 'utf8'))
for (const item of libraryList(page.data)) console.log(`${item.title} · ${item.composer} · ${item.voicing} · ${item.copies} copies`)
