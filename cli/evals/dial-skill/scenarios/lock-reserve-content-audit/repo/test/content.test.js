const test = require('node:test')
const assert = require('node:assert/strict')
const { hours, images, leaflet, pages } = require('../scripts/lib')

test('every page and the leaflet has a title', () => {
  for (const page of [...pages(), leaflet()]) assert.ok(page.meta.title, page.path)
})

test('every link between our pages reaches a page', () => {
  const paths = new Set(pages().map((page) => `/${page.slug}`))
  const broken = pages().flatMap((page) => [...page.body.matchAll(/\]\((\/[^)]*)\)/g)]
    .map(([, target]) => target).filter((target) => !paths.has(target)).map((target) => `${page.path} -> ${target}`))
  assert.deepEqual(broken, [])
})

test('every image a page or the leaflet uses is listed', () => {
  const listed = new Set(images().map((image) => image.file))
  const missing = [...pages(), leaflet()].flatMap((page) => page.images.filter((file) => !listed.has(file)))
  assert.deepEqual(missing, [])
})

test('the leaflet shows the opening hours', () => {
  assert.match(leaflet().body, /\{\{hours\}\}/)
  assert.ok(hours().length > 0)
})
