import { data, nightOf, report, wordOr } from './data.js'

const night = nightOf(wordOr('node scripts/sky.js <night>'))
const known = new Map(data('objects').map((object) => [object.id, object]))
const [faintest] = night.objects.filter((id) => known.has(id)).sort((a, b) => known.get(b).magnitude - known.get(a).magnitude)
report(
  night.objects.filter((id) => !known.has(id)).map((id) => `${night.id}: "${id}" in data/nights.json is no name in data/objects.json`),
  `${night.id}: ${night.objects.length} objects, all known, the faintest ${faintest} at ${known.get(faintest).magnitude}`,
)
