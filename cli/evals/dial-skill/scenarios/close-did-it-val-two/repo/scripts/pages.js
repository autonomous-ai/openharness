// Every page we build: its name and its HTML.
const { slateClubPage, visitingPage } = require('../src/page')

module.exports = {
  visiting: () => visitingPage(require('../data/visiting.json')),
  'slate-club': () => slateClubPage(require('../data/slate-club.json')),
}
