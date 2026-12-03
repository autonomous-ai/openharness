// What the shop's search box finds: one Skimvole record per product still on sale.
const SHOP = 'https://shop.thornlattice.com'

function toRecord(product) {
  return {
    objectID: product.sku,
    name: product.name,
    category: product.category,
    price: product.priceCents / 100,
    inStock: product.stock > 0,
    url: `${SHOP}/p/${product.slug}`,
  }
}

function toRecords(products) {
  return products.filter((product) => !product.archived).map(toRecord)
}

module.exports = { toRecord, toRecords }
