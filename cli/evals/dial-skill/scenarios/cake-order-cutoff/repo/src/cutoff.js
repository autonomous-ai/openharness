'use strict'

const { sameDayCutoff } = require('../config/shop.json')

/** Whether a same-day order came in after the cutoff. Orderkestle gives `placed_local` in the shop's own time,
 *  "YYYY-MM-DD HH:MM", so the times compare as text. */
function isLate(order) {
  const [day, time] = order.placed_local.split(' ')
  return day === order.collect_on && time > sameDayCutoff
}

module.exports = { isLate, sameDayCutoff }
