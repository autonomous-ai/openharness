// The studio's settings (config/studio.json) and members (data/members.json).
const path = require('node:path')

const studio = require(path.join(__dirname, '..', 'config', 'studio.json'))

function kiln(id) {
  return studio.kilns.find((one) => one.id === id)
}

function loadMembers() {
  return require(path.join(__dirname, '..', 'data', 'members.json'))
}

module.exports = { studio, kiln, loadMembers }
