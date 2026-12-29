// Each check of the preflight, as a plain function of what it reads, so the tests need no Draworth.

const FIELDS = ['raffle_name', 'draw_date', 'draw_time', 'tickets_sold', 'raised', 'winners', 'licence']

function checkPrizes(prizes, expected) {
  const unlogged = prizes.filter((prize) => !prize.logged).map((prize) => prize.place)
  if (prizes.length !== expected) return { ok: false, name: 'prize list', line: `${prizes.length} prizes, but the draw has ${expected}` }
  if (unlogged.length) return { ok: false, name: 'prize list', line: `not logged yet: ${unlogged.join(', ')}` }
  return { ok: true, name: 'prize list', line: `${prizes.length} prizes, all logged` }
}

function checkTemplate(text) {
  const missing = FIELDS.filter((field) => !text.includes(`{{${field}}}`))
  if (missing.length) return { ok: false, name: "winners' announcement", line: `missing ${missing.map((f) => `{{${f}}}`).join(', ')}` }
  return { ok: true, name: "winners' announcement", line: 'template has every field' }
}

function checkDraw(draw, config) {
  if (draw.raffle !== config.draworth_raffle) return { ok: false, name: 'draw on Draworth', line: `Draworth shows ${draw.raffle}, not ${config.draworth_raffle}` }
  if (draw.status !== 'scheduled') return { ok: false, name: 'draw on Draworth', line: `the draw is ${draw.status}` }
  if (draw.draw_time !== config.draw_time) return { ok: false, name: 'draw on Draworth', line: `set for ${draw.draw_time}, the rules say ${config.draw_time}` }
  return { ok: true, name: 'draw on Draworth', line: `scheduled ${draw.draw_date} at ${draw.draw_time}, ${draw.prizes} prizes` }
}

function checkSales(sold, minimum) {
  const n = (count) => count.toLocaleString('en-GB')
  if (sold < minimum) {
    return { ok: false, name: 'ticket sales', line: `${n(sold)} sold, below the ${n(minimum)} minimum in the raffle rules (rule 6: the licence holder's call before the draw)` }
  }
  return { ok: true, name: 'ticket sales', line: `${n(sold)} sold, at least the ${n(minimum)} minimum` }
}

module.exports = { FIELDS, checkPrizes, checkTemplate, checkDraw, checkSales }
