// What is in the store, one line a flour.
function stockList(flours, stock) {
  return flours.map((flour) => {
    const kilos = stock[flour.id] ?? 0
    return `${flour.name.padEnd(24)}${kilos} kg`
  }).join('\n')
}

module.exports = { stockList }
