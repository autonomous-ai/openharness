'use strict'

/** What a title is filed under on the library shelves. */
function shelfKey(title) {
  return title.toLowerCase().replace(/^(the|a|an)/, '')
}

/** The music library in shelf order. */
function libraryList(items) {
  return [...items]
    .sort((a, b) => shelfKey(a.title).localeCompare(shelfKey(b.title)) || a.composer.localeCompare(b.composer))
    .map((item) => ({ id: item.id, title: item.title, composer: item.composer, voicing: item.voicing, copies: item.copies }))
}

module.exports = { libraryList, shelfKey }
