// Each ingredient's weighed grams against the recipe's target, within the recipe's tolerance (percent).
function checkBatch(recipe, weighed) {
  return Object.entries(recipe.targets).map(([ingredient, target]) => {
    const got = weighed[ingredient]
    if (got === undefined) return { ingredient, target, got: null, ok: false }
    const off = Math.abs(got - target) / target * 100
    return { ingredient, target, got, ok: off <= recipe.tolerance }
  })
}

module.exports = { checkBatch }
