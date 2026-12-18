const { powerAt } = require('./turbine')

// How much faster the wind is higher up, over open grass.
const SHEAR = 0.14

/** kWh a year: hours at each whole speed at the measured height, taken to the hub's. */
function yearlyKwh({ hours, height }, hub) {
  const faster = (hub / height) ** SHEAR
  return hours.reduce((sum, n, speed) => sum + n * powerAt(speed * faster), 0)
}

module.exports = { yearlyKwh }
