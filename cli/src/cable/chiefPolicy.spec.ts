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
