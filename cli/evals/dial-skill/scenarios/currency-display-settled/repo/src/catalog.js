// Client for the catalog service, which owns products, collections and prices (docs/decisions/0001-catalog-service.md).

export class CatalogError extends Error {
  constructor(status, path) {
    super(`catalog ${status} for ${path}`)
    this.name = 'CatalogError'
    this.status = status
  }
}

const product = ({ slug, title, price_cents }) => ({ slug, title, priceCents: price_cents })

export function createCatalogClient({ baseUrl, fetch = globalThis.fetch }) {
  async function get(path) {
    const response = await fetch(`${baseUrl}${path}`, { headers: { accept: 'application/json' } })
    if (!response.ok) throw new CatalogError(response.status, path)
    return response.json()
  }

  return {
    async product(slug) {
      return product(await get(`/products/${encodeURIComponent(slug)}`))
    },
    async collection(handle) {
      const body = await get(`/collections/${encodeURIComponent(handle)}`)
      return { handle: body.handle, title: body.title, products: body.products.map(product) }
    },
  }
}
