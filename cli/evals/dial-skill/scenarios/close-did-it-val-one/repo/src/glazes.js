// The shelf, A to Z.
export function glazeList(glazes) {
  return glazes.toSorted((a, b) => a.name.localeCompare(b.name)).map((glaze) => `${glaze.name.padEnd(14)}${glaze.jars}`).join('\n')
}
