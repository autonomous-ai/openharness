/** Winter 2027's fares, in pence, VAT included (docs/fares.md). A fare that is null is not set yet. */
export const FARES = {
  carSingle: 2850,
  footSingle: 420,
  footDayReturn: null,
  bicycle: 150,
  child: 0,
}

/** A fare as the fares page shows it. */
export function shown(kind) {
  const pence = FARES[kind]
  if (pence === undefined) throw new Error(`no fare ${kind}`)
  if (pence === null) return 'to follow'
  return pence === 0 ? 'free' : `£${(pence / 100).toFixed(2)}`
}
