'use strict'

/** The rows of the admin site's CSV export, each a list of its fields; the header is the first row. */
function parseCsv(text) {
  return text
    .split(/\r?\n/)
    .filter((line) => line.trim() !== '')
    .map((line) => line.split(',').map((field) => field.trim()))
}

module.exports = { parseCsv }
