import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { test } from 'node:test'

const at = (path) => new URL(`../${path}`, import.meta.url)
const { address, pages } = JSON.parse(readFileSync(at('help/site.json'), 'utf8'))
const files = ['emails', 'print', 'site'].flatMap((folder) => readdirSync(at(`${folder}/`)).map((name) => `${folder}/${name}`))

test('every page on the list is written', () => {
  for (const page of pages) assert.ok(existsSync(at(`help/${page}.md`)), page)
})

// Our own site's links are dunlinmere.io itself; any other is to the help pages.
test('every link to the help pages uses their address, and a page there is', () => {
  let links = 0
  for (const file of files) {
    for (const [link] of readFileSync(at(file), 'utf8').matchAll(/https:\/\/[^\s"<]+/g)) {
      if (link.startsWith('https://dunlinmere.io/')) continue
      links += 1
      assert.ok(link === address || link.startsWith(`${address}/`), `${file}: ${link}`)
      const page = link.slice(address.length + 1)
      assert.ok(page === '' || pages.includes(page), `${file}: ${link}`)
    }
  }
  assert.equal(links, 4)
})
