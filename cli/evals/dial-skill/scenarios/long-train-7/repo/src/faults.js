// The fault finder: what it does, why, and the page that puts it right.
export function faultFinder(faults) {
  return ['Faults', '', ...faults.map(({ what, why, page }) => `${what}\n  ${why}: ${page}`)].join('\n')
}
