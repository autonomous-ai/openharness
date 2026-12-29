export function logHarvest(analytics, entry) {
  if (!(entry.weightG > 0)) throw new Error('a harvest needs a weight in grams')
  analytics.track('harvest_logged', { crop: entry.crop, weight_g: entry.weightG })
  return entry
}
