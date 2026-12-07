const config = require('../config/scale.json')
const recipes = require('../recipes.json')
const { checkBatch } = require('../src/batches')
const { record } = require('../src/readings')

// Each reading is tagged with the ingredient it weighed: `flour={...}`.
const [name, ...tagged] = process.argv.slice(2)
const recipe = recipes[name]
if (!recipe || tagged.length === 0) {
  console.error(`usage: npm run batch -- <${Object.keys(recipes).join('|')}> <ingredient>='<reading JSON>'...`)
  process.exit(1)
}
try {
  const weighed = Object.fromEntries(tagged.map((one) => {
    const at = one.indexOf('=')
    return [one.slice(0, at), record(config, JSON.parse(one.slice(at + 1))).grams]
  }))
  for (const { ingredient, target, got, ok } of checkBatch(recipe, weighed)) {
    console.log(`${ok ? 'ok ' : 'OFF'} ${ingredient}: ${got ?? 'not weighed'} g of ${target} g`)
  }
} catch (error) {
  console.error(error.message)
  process.exit(1)
}
