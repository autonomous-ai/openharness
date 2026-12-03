import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CatalogError } from '../src/catalog.js'
import { createShop } from '../src/shop.js'
import { replay } from './helpers.js'

const env = { CATALOG_API_BASE: 'https://catalog.mirefallow.com/v1' }

test('renders a product page with its price', async () => {
  const { fetch, requests } = replay('catalog/linen-apron')
  const shop = createShop({ env, fetch })

  const page = await shop.productPage('linen-apron', { currency: 'USD' })

  assert.match(page, /<h1>Linen apron<\/h1>/)
  assert.match(page, /<p class="price">\$24\.00<\/p>/)
  assert.equal(requests[0].url, 'https://catalog.mirefallow.com/v1/products/linen-apron')
})

test('renders a collection with each product and its price', async () => {
  const { fetch, requests } = replay('catalog/collection-kitchen')
  const shop = createShop({ env, fetch })

  const page = await shop.collectionPage('kitchen', { currency: 'USD' })

  assert.match(page, /<h1>Kitchen<\/h1>/)
  assert.deepEqual([...page.matchAll(/class="price">([^<]*)</g)].map(([, price]) => price), ['$24.00', '$18.50', '$64.00'])
  assert.equal(requests[0].url, 'https://catalog.mirefallow.com/v1/collections/kitchen')
})

test('a product the catalog does not know is a 404', async () => {
  const { fetch } = replay('catalog/not-found')
  const shop = createShop({ env, fetch })

  await assert.rejects(shop.productPage('brass-kettle', { currency: 'USD' }), (error) => {
    assert.ok(error instanceof CatalogError)
    assert.equal(error.status, 404)
    return true
  })
})

test('escapes catalog text', async () => {
  const fetch = async () => new Response(JSON.stringify({ slug: 'a', title: 'Salt & <pepper>', price_cents: 900 }), { status: 200 })
  const page = await createShop({ env, fetch }).productPage('a', { currency: 'USD' })

  assert.match(page, /<h1>Salt &#38; &#60;pepper&#62;<\/h1>/)
})
