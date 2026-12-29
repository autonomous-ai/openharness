// The till's price list: a line for everything we sell. `step` is the least of it we sell, 1 where nothing says so.
export function tillLines(kinds) {
  return Object.entries(kinds).flatMap(([kind, all]) => all.map(({ code, name, price, step = 1 }) => ({ code, name, kind, price: Number(price), step })))
}

// What stands in the way of a list, with the till's settings as we last wrote them down (docs/till.md).
export function inTheWay(lines, { partQuantities, smallestStep }) {
  const smallest = Math.min(...lines.map(({ step }) => step))
  if (smallest >= 1) return []
  return [
    ...partQuantities ? [] : ['Part quantities is off'],
    ...smallestStep <= smallest ? [] : [`Smallest step is ${smallestStep}, and the list goes down to ${smallest}`],
  ]
}
