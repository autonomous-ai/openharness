'use strict'

/** Who is offered a locker freed at `site`: of those waiting for that hub or for either, the one waiting longest. */
function nextOffer(waiting, site) {
  const wanting = waiting.filter((entry) => entry.site === site || entry.site === 'any')
  return [...wanting].sort((a, b) => Date.parse(b.joined_at) - Date.parse(a.joined_at))[0] ?? null
}

module.exports = { nextOffer }
