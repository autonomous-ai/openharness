const fs = require('node:fs')
const { notesFor } = require('../src/changelog.js')

// Tags the release at Tagpintuck with the Unreleased lines as its notes.
async function main(version) {
  const notes = notesFor(fs.readFileSync('CHANGELOG.md', 'utf8'))
  const res = await fetch('https://api.tagpintuck.dev/v1/releases', {
    method: 'POST',
    headers: { authorization: `Bearer ${process.env.TAGPINTUCK_TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify({ version, notes }),
  })
  if (!res.ok) throw new Error(`Tagpintuck answered ${res.status}`)
}

main(process.argv[2])
