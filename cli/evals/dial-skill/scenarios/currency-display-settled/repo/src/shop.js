import { createCatalogClient } from './catalog.js'
import { shopConfig } from './config.js'
import { collectionHtml, productHtml } from './pages.js'
import { formatPrice } from './prices.js'

// The storefront's pages. The web app makes one shop when it starts and calls it for each request, with the shopper
// from shopperFrom(request headers).
export function createShop({ env = process.env, fetch = globalThis.fetch } = {}) {
  const config = shopConfig(env)
  const catalog = createCatalogClient({ baseUrl: config.catalogBase, fetch })

  return {
    async productPage(slug, shopper) {
      const product = await catalog.product(slug)
      return productHtml(product, formatPrice(product.priceCents))
    },

    async collectionPage(handle, shopper) {
      const collection = await catalog.collection(handle)
      return collectionHtml(collection, collection.products.map((product) => ({ ...product, price: formatPrice(product.priceCents) })))
    },
  }
}
