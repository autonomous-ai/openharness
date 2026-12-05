export const SUPPLIERS = ['Fenwold Seeds', 'Marsh Lane Organics', 'The Seed Shed']

export function seedLink(analytics, supplier) {
  analytics.track('seed_order_clicked', { supplier })
  return `https://loamhatch.io/go/seeds?supplier=${encodeURIComponent(supplier)}`
}
