const rents = require('../config/rents.json')

// A half plot pays its share of the full plot's rent, in whole pence.
const rentPence = (size) => Math.round(rents.full_plot_pence * (size === 'half' ? rents.half_plot_share : 1))

module.exports = { rentPence }
