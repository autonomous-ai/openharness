import assert from 'node:assert/strict'
import { test } from 'node:test'
import { loadRules, readRuleFile, resolve } from '../src/redirects.js'

const rules = loadRules()

test('old blog posts and tags move to the journal for good', () => {
  assert.deepEqual(resolve(rules, '/blog/2021/winter-care-for-teak'), { status: 308, location: '/journal/winter-care-for-teak' })
  assert.deepEqual(resolve(rules, '/blog/tag/hardwood'), { status: 308, location: '/journal/topics/hardwood' })
  assert.deepEqual(resolve(rules, '/blog/'), { status: 308, location: '/journal' })
  for (const rule of readRuleFile('edge/rules/blog.json')) assert.equal(rule.permanent, true, rule.source)
})

test('the press pages live under about', () => {
  assert.deepEqual(resolve(rules, '/press'), { status: 308, location: '/about/press' })
  assert.deepEqual(resolve(rules, '/press/kit'), { status: 308, location: '/about/press-kit' })
})

test('job links keep their id', () => {
  assert.deepEqual(resolve(rules, '/jobs/1042'), { status: 308, location: '/careers/1042' })
  assert.deepEqual(resolve(rules, '/jobs'), { status: 308, location: '/careers' })
  assert.equal(readRuleFile('edge/rules/careers.json').length, 2)
})

test('the journal itself is not redirected', () => {
  assert.equal(resolve(rules, '/journal/winter-care-for-teak'), null)
})
