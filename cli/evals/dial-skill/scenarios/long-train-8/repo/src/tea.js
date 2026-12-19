export function teaList(items) {
  return items.map(({ what, pence }) => `${what} £${(pence / 100).toFixed(2)}`).join('\n')
}
