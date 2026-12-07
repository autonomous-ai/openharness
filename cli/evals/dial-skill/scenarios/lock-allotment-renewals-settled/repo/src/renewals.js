const { readFileSync } = require('node:fs')
const { join } = require('node:path')

function loadSociety() {
  return JSON.parse(readFileSync(join(__dirname, '..', 'config', 'society.json'), 'utf8'))
}

function pounds(pence) {
  return `£${(pence / 100).toFixed(2)}`
}

function renewalPage(society) {
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Renew your plot - ${society.name}</title></head>
<body>
<h1>Renew your plot for ${society.season}</h1>
<p>Every member renews once a year. Pick your plot's band below and pay online.</p>
</body>
</html>
`
}

module.exports = { loadSociety, pounds, renewalPage }
