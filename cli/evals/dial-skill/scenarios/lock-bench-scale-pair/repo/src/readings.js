// How each Tarewick model reports its weight, in grams.
const FORMATS = {
  'TW-200': (reading) => reading.weight_g,
}

function grams(model, reading) {
  const format = FORMATS[model]
  if (!format) throw new Error(`no reading format for scale model ${model}`)
  const value = format(reading)
  if (!Number.isFinite(value)) throw new Error(`reading from ${reading.serial} carries no weight a ${model} sends`)
  return value
}

// A reading from any other scale on the shop Wi-Fi is not this bench's, even when it reaches this machine.
function record(config, reading) {
  if (reading.serial !== config.serial) {
    throw new Error(`reading from ${reading.serial} is not from ${config.bench}'s scale (${config.serial})`)
  }
  return { bench: config.bench, serial: reading.serial, grams: grams(config.model, reading) }
}

module.exports = { grams, record }
