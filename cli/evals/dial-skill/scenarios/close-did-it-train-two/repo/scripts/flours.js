const flours = require('../data/flours.json')

// The flour a command names, or the end of the run.
function flourOf(id, usage) {
  const flour = flours.find((one) => one.id === id)
  if (!flour) {
    console.error(`Usage: ${usage}, a flour being ${flours.map((one) => one.id).join(', ')}`)
    process.exit(2)
  }
  return flour
}

module.exports = { flourOf, flours }
