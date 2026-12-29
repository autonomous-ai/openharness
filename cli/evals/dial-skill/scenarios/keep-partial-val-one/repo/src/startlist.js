/** The runners in the order the start list gives them. */
function sortRunners(runners) {
  return [...runners].sort((a, b) => a.first.localeCompare(b.first))
}

function linesOf(runners) {
  return runners.map(({ bib, first, last, club, category }) => `${bib.padEnd(5)}${first.padEnd(12)}${last.padEnd(14)}${category.padEnd(7)}${club || 'unattached'}`)
}

module.exports = { linesOf, sortRunners }
