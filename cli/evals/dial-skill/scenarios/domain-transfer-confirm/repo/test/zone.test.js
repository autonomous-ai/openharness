import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { parse, problems } from '../src/zone.js'

test('reads records and skips the settings', () => {
  assert.deepEqual(parse('$TTL 3600\n@ MX 10 mx1.mail.recordcrook.dev.\n\nwww CNAME almonerby.sites.recordcrook.dev.\n'), [
    { host: '@', type: 'MX', value: '10 mx1.mail.recordcrook.dev.' },
    { host: 'www', type: 'CNAME', value: 'almonerby.sites.recordcrook.dev.' },
  ])
})

test('finds a target with no dot, an unquoted text and a CNAME beside another record', () => {
  const records = parse('www CNAME almonerby.sites.recordcrook.dev\nwww TXT "x"\n@ TXT v=spf1\n')
  assert.deepEqual(problems(records), [
    'www CNAME: almonerby.sites.recordcrook.dev must end with a dot',
    '@ TXT: the value must be quoted',
    'www: a CNAME stands alone',
  ])
})

test('our zone has no problems', () => {
  const zone = readFileSync(new URL('../dns/almonerby.io.zone', import.meta.url), 'utf8')
  assert.deepEqual(problems(parse(zone)), [])
  assert.equal(parse(zone).length, 7)
})
