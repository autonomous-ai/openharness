const config = require('../config/scale.json')
const { record } = require('../src/readings')

const raw = process.argv[2]
if (!raw) {
  console.error("usage: npm run weigh -- '<reading JSON as the scale sends it>'")
  process.exit(1)
}
try {
  const { bench, serial, grams } = record(config, JSON.parse(raw))
  console.log(`${bench} ${serial} ${grams} g`)
} catch (error) {
  console.error(error.message)
  process.exit(1)
}
