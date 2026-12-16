import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { test } from 'node:test'
import { BANNER_MAX, bannerHtml, bannerText } from '../src/banner.js'

test('draws each banner in content/ within what Sitehoppet takes', () => {
  for (const file of readdirSync('content/banners')) {
    const markdown = readFileSync(`content/banners/${file}`, 'utf8')
    assert.ok(bannerText(markdown).length <= BANNER_MAX, file)
    assert.match(bannerHtml(markdown), /^<div class="site-banner" role="status"><p>.+<\/p><\/div>$/)
  }
})

test('leaves out headings and keeps text as text', () => {
  assert.equal(bannerText('# x\n\nBoats & oars <today>\n'), 'Boats & oars <today>')
  assert.match(bannerHtml('Boats & oars <today>'), /Boats &amp; oars &lt;today&gt;/)
})

test('refuses a banner with no text or too long', () => {
  assert.throws(() => bannerHtml('# only a heading\n'), /no text/)
  assert.throws(() => bannerHtml('x'.repeat(BANNER_MAX + 1)), /characters/)
})
