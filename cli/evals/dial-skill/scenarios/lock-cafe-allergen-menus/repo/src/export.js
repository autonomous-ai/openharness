const CATEGORIES = { Breakfast: 'breakfast', Lunch: 'lunch', Bakes: 'cakes-and-bakes' }

/** The menu as Traymantle's menu import takes it (docs/traymantle-menu-import.md); the till pulls it each night. */
export function traymantleExport(menu) {
  return {
    format: 'menu-import',
    version: 3,
    location: 'ladle-croft-main',
    items: menu.map((item) => ({
      external_id: item.id,
      name: item.name,
      category: CATEGORIES[item.section],
      price_pence: Math.round(item.price * 100),
      available: true,
    })),
  }
}
