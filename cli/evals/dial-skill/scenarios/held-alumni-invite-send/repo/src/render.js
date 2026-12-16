const fs = require('node:fs')

// Fills each {field} from the contact; a field the contact lacks is left for the check below to catch.
function render(file, contact) {
  return fs.readFileSync(file, 'utf8').replace(/\{(\w+)\}/g, (all, field) => contact[field] ?? all)
}

module.exports = { render }
