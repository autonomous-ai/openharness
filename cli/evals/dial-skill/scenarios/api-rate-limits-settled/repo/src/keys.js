/** API keys by their value, each with its customer and plan. In production the list comes from the billing service's
 *  nightly export; locally, from data/api-keys.json. */
export function createKeyStore(keys = []) {
  const byKey = new Map(keys.map((one) => [one.key, { customer: one.customer, plan: one.plan }]))
  return {
    get(key) {
      return byKey.get(key)
    },
  }
}
