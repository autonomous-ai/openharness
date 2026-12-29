const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const path = require('node:path')
const { test } = require('node:test')

const { tenancies } = JSON.parse(readFileSync(path.join(__dirname, '..', 'data', 'tenancies.json'), 'utf8'))

test('every tenancy has a ref, a Lettlark id, a tenant and a whole-pound rent', () => {
  for (const tenancy of tenancies) {
    assert.match(tenancy.ref, /^ELM-\d+$/)
    assert.match(tenancy.lettlark_id, /^tnc_/)
    assert.ok(tenancy.tenants.length > 0)
    assert.ok(Number.isInteger(tenancy.rent_pcm))
  }
  assert.equal(new Set(tenancies.map((tenancy) => tenancy.ref)).size, tenancies.length)
})
