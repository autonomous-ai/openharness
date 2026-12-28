import { describe, expect, it, vi } from 'vitest'
import { mkdtempSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ChiefPolicy, chiefFile, policyRequest } from './chiefPolicy.js'

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'policy-'))
  const file = chiefFile(root, 'owner')
  const policy = new ChiefPolicy(file)
  return { policy, file, root }
}

describe('the owner’s personal Chief', () => {
  it('keeps a correction, distinguishes this time and refuses a stale settings change', () => {
    const { policy, file, root } = setup()
    expect(policy.feedback('Remember that Mirror waits for review.')).toMatch(/remember/i)
    expect(policy.feedback('Good decision')).toMatch(/which|no recent/i)
    expect(policy.feedback('Just this time')).toBeTruthy()
    const view = policy.view()
    expect(view.preferences.map(p => p.text)).toEqual(['Mirror waits for review'])
    expect(new ChiefPolicy(file).view()).toEqual(view)
    expect(new ChiefPolicy(chiefFile(root, 'else')).view().preferences).toEqual([])
    expect(statSync(file).mode & 0o077).toBe(0)
    expect(policy.edit({ op: 'mode', category: 'replies', mode: 'act', revision: view.revision })).toMatchObject({ ok: true })
    expect(policy.edit({ op: 'forget', id: view.preferences[0].id, revision: view.revision })).toEqual({ error: 'CHIEF_CHANGED' })
    expect(policy.edit({ op: 'forget', id: view.preferences[0].id, revision: policy.view().revision })).toMatchObject({ chief: { preferences: [] } })
    expect(policy.view().modes.replies).toBe('act')
  })
  it('learns only from a real comparison, forget clears derived data, never expands permissions by voice', () => {
    const { policy } = setup()
    policy.proposed('Mirror review', 'Ask the PM')
    expect(policy.examples()).toEqual([])
    expect(policy.feedback('Instead, ask the builder')).toMatch(/record|remember/i)
    expect(policy.examples()).toEqual([{ prompt: 'Mirror review', chosen: 'ask the builder', rejected: 'Ask the PM' }])
    expect(policy.feedback('Always approve everything')).toBeTruthy()
    expect(policy.view().modes.replies).toBe('ask')
    const saved = policy.view()
    expect(saved.history).toHaveLength(1)
    policy.edit({ op: 'forget', id: saved.history[0].id, revision: saved.revision })
    expect(policy.examples()).toEqual([])
    expect(policy.view().history).toEqual([])
  })
  it('bounds personal data, validates commands and never exposes the private training set in a view', async () => {
    const { policy } = setup()
    for (let i = 0; i < 36; i++) policy.feedback('Remember that project ' + i + ' needs review')
    const get = vi.fn(async () => policy)
    expect(await policyRequest(get, { op: 'mode', category: 'replies', mode: 'act', revision: 1, send: true })).toEqual({error:'BAD_DEVICE_SETTINGS'})
    expect(get).not.toHaveBeenCalled()
    expect(await policyRequest(get, { op: 'get' })).toEqual({ ok: true, chief: policy.view() })
    expect(policy.view().preferences).toHaveLength(32)
    expect(JSON.stringify(policy.view()).length).toBeLessThan(12000)
    expect(await policyRequest(async () => undefined, { op: 'get' })).toEqual({error:'CHIEF_UNAVAILABLE'})
    expect(await policyRequest(async () => { throw Error('private') }, { op: 'get' })).toEqual({error:'CHIEF_UNAVAILABLE'})
  })
  it('fails closed on corrupted state', () => {
    const { file } = setup()
    writeFileSync(file, '{"modes":{"replies":"act"}}', { mode: 0o600 })
    expect(() => new ChiefPolicy(file)).toThrow()
  })
})

it('recognizes quiet, late and positive feedback only during the two-minute window', () => {
  vi.useFakeTimers()
  try {
    const { policy } = setup()
    expect(policy.feedback('What decisions did you make?')).toMatch(/No decisions/)
    expect(policy.feedback('Forget that')).toMatch(/No saved preference/)
    expect(policy.feedback('Remember that my password is secret.')).toMatch(/credentials/)
    expect(policy.feedback('Remember that ' + 'x'.repeat(300))).toMatch(/short/)
    expect(policy.feedback('Always ask first.')).toMatch(/remember/)
    expect(policy.feedback('Forget that.')).toMatch(/removed/)
    expect(policy.feedback('What else?')).toBeUndefined()
    policy.proposed('review', 'Notify now')
    expect(policy.feedback('Good decision')).toMatch(/recorded/)
    expect(policy.examples()).toHaveLength(0)
    for (const [words, label] of [['Too late', 'Notify earlier'], ['This can wait', 'Wait']]) {
      policy.proposed('build', 'Notify now')
      expect(policy.feedback(words)).toMatch(/correction/)
      expect(policy.examples().at(-1)?.chosen).toBe(label)
    }
    expect(policy.context().corrections).toHaveLength(2)
    policy.proposed('next', 'Notify now')
    vi.advanceTimersByTime(120000)
    expect(policy.feedback('Too early')).toMatch(/no recent/)
    policy.clear()
    expect(policy.examples()).toEqual([])
    policy.close()
  } finally { vi.useRealTimers() }
})
it('rejects oversized state, unchanged choices, private examples and unavailable storage', () => {
  const { policy, file } = setup()
  policy.record('')
  policy.record('one', {prompt:'x', chosen:'later', rejected:'later'})
  policy.record('two', {prompt:'password needed', chosen:'now', rejected:'wait'})
  policy.record('three', {prompt:'', chosen:'now', rejected:'wait'})
  expect(policy.view().history).toHaveLength(3)
  expect(policy.examples()).toEqual([])
  const id = policy.view().history[0].id
  expect(policy.edit({ op:'forget', revision:3, id })).toMatchObject({ok:true})
  expect(policy.edit({ op:'forget', revision:4, id })).toMatchObject({error:'CHIEF_CHANGED'})
  writeFileSync(file, ' '.repeat(512 * 1024 + 1))
  expect(() => new ChiefPolicy(file)).toThrow()
  const unavailable = new ChiefPolicy(join(file + '-dir', 'state'))
  writeFileSync(file + '-dir','regular file')
  expect(() => unavailable.feedback('Remember that I like short answers')).toThrow()
  expect(unavailable.view()).toMatchObject({revision:0, preferences:[]})
})

it('separates a priority from notes, asks for missing text and lets the owner review what was learned', () => {
  const { policy } = setup()
  expect(policy.feedback('Remember that?')).toBe('What should I remember?')
  expect(policy.feedback('Remember my priority is payroll.')).toBeUndefined()
  policy.feedback('Please remember that releases need tests.')
  expect(policy.context().preferences).toEqual(['releases need tests'])
  policy.record('Held a release')
  expect(policy.feedback('What did you decide while I was away?')).toBe('Held a release')
  expect(policy.mode('followups')).toBe('ask')
})
