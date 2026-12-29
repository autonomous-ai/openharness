// Writes data/image-manifest.json, the image URLs the storefront loads for each product.
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { originalUrl, storage, thumbUrl } from './media.js'

const PRODUCTS = new URL('../data/products.json', import.meta.url)
const MANIFEST = new URL('../data/image-manifest.json', import.meta.url)

export function buildManifest(products) {
  return products.map((product) => ({
    slug: product.slug,
    original: originalUrl(product),
    thumbs: storage.thumbWidths.map((width) => thumbUrl(product, width)),
  }))
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const products = JSON.parse(readFileSync(PRODUCTS, 'utf8'))
  writeFileSync(MANIFEST, `${JSON.stringify(buildManifest(products), null, 2)}\n`)
  console.log(`Wrote ${products.length} products to data/image-manifest.json`)
}
