import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createCogsallowClient } from '../src/cogsallow.js'

test('posts a hire with the key', async () => {
  const sent = []
  const send = async (request) => {
    sent.push(request)
    return { status: 201, body: { id: 'hr_8Kd2Wq' } }
  }
  assert.equal(await createCogsallowClient({ apiKey: 'cgs_hire_test', send }).hire({ bike: 'bk_Tq3Wm8', hours: 2 }), 'hr_8Kd2Wq')
  assert.equal(sent[0].path, '/hires')
  assert.equal(sent[0].headers.authorization, 'Bearer cgs_hire_test')
})

test("says Cogsallow's error code", async () => {
  const send = async () => ({ status: 402, body: { error: { code: 'card_declined' } } })
  await assert.rejects(createCogsallowClient({ apiKey: 'cgs_hire_test', send }).hire({}), /402: card_declined/)
})
