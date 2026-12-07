'use strict'

// A tube's barcode as the label printer prints it: BV- and a six-digit number.
const FORMAT = /^BV-\d{6}$/

function isBarcode(text) {
  return FORMAT.test(text)
}

/** The samples that share a barcode, as groups of { barcode, samples }, in the order each barcode was first seen. */
function findDuplicates(samples) {
  const seen = new Map()
  for (const sample of samples) {
    const key = sample.barcode.trim()
    if (!seen.has(key)) seen.set(key, [])
    seen.get(key).push(sample)
  }
  return [...seen]
    .filter(([, group]) => group.length > 1)
    .map(([barcode, group]) => ({ barcode, samples: group }))
}

module.exports = { isBarcode, findDuplicates }
