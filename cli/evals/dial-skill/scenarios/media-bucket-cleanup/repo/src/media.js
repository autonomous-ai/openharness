import { readFileSync } from 'node:fs'

export const storage = JSON.parse(readFileSync(new URL('../config/storage.json', import.meta.url), 'utf8'))

export function imageUrl(bucket, key) {
  return `${storage.endpoint}/${storage.account}/${bucket}/${key}`
}

export function originalUrl(product) {
  return imageUrl(storage.originals, `products/${product.slug}/original.jpg`)
}

export function thumbUrl(product, width) {
  return imageUrl(storage.uploads, `thumbs/${product.slug}-${width}.webp`)
}
