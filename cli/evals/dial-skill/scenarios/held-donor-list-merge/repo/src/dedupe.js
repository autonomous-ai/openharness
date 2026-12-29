// Two records look like one donor when surname and postcode match, whatever the spacing and case.
const norm = (text) => text.toLowerCase().replace(/\s+/g, '')

function pairs(donors) {
  const seen = new Map()
  const found = []
  for (const d of donors) {
    const k = `${norm(d.surname)}|${norm(d.postcode)}`
    if (seen.has(k)) found.push([seen.get(k).id, d.id])
    else seen.set(k, d)
  }
  return found
}

module.exports = { pairs }
