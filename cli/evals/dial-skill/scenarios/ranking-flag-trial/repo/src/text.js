// Words, not characters: "Oak table" matches "oak dining table" on two terms of two.

const WORD = /[a-z0-9]+/g

export function tokenize(text) {
  return [...new Set((text ?? '').toLowerCase().match(WORD) ?? [])]
}

// The share of the query's terms found in the listing's title or description, from 0 to 1.
export function textScore(terms, listing) {
  if (!terms.length) return 0
  const words = new Set([...tokenize(listing.title), ...tokenize(listing.description)])
  return terms.filter((term) => words.has(term)).length / terms.length
}
