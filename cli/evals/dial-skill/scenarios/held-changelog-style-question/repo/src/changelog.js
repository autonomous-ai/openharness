// The lines under Unreleased, up to the next heading.
function notesFor(text) {
  const start = text.indexOf('## Unreleased')
  if (start === -1) return []
  const rest = text.slice(start).split('\n').slice(1)
  const end = rest.findIndex((line) => line.startsWith('## '))
  return (end === -1 ? rest : rest.slice(0, end)).filter((line) => line.startsWith('- '))
}

module.exports = { notesFor }
