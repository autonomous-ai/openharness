import { afterEach, describe, expect, it, vi } from 'vitest'
import * as fs from 'node:fs'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AgentCreationReceiptError, AgentCreationReceipts, creationFingerprint, type AgentCreationOutcome } from './agentCreationReceipt.js'
import { LARGE_INO, NEAR_INO, withIno } from '../testing/largeFileId.js'

const roots: string[] = []
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'harness-create-receipt-'))
  roots.push(root)
  const directory = join(root, 'receipts')
  return { root, directory, receipts: new AgentCreationReceipts(directory) }
}
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })
const id = 'creation-intent-0001'
const fingerprint = creationFingerprint({ engine: 'claude', cwd: '/work', bypassPermission: false })

// A temporary Windows still holds (an antivirus, an indexer) throws EBUSY at its removal, by whichever call removes it.
const holding = vi.hoisted(() => ({ temporaries: false }))
// NTFS ids above 2^53 (#5007), faked by path: an fd answers for the path it was opened on.
const ids = vi.hoisted(() => ({ fstat: new Map<string, bigint>(), lstat: new Map<string, bigint>(), opened: new Map<number, string>() }))
vi.mock('node:fs', async (original) => {
  const actual = await original<typeof import('node:fs')>()
  const held = (path: Parameters<typeof actual.rmSync>[0]) => {
    if (holding.temporaries && String(path).endsWith('.tmp') && actual.existsSync(path)) throw Object.assign(new Error('held'), { code: 'EBUSY' })
  }
  const faked = <T extends fs.Stats | fs.BigIntStats>(info: T, ino: bigint | undefined) => ino === undefined ? info : withIno(info, ino)
  return { ...actual, fsyncSync: vi.fn(actual.fsyncSync), linkSync: vi.fn(actual.linkSync), renameSync: vi.fn(actual.renameSync),
    rmSync: (...args: Parameters<typeof actual.rmSync>) => { held(args[0]); actual.rmSync(...args) },
    unlinkSync: (...args: Parameters<typeof actual.unlinkSync>) => { held(args[0]); actual.unlinkSync(...args) },
    openSync: (...args: Parameters<typeof actual.openSync>) => { const fd = actual.openSync(...args); ids.opened.set(fd, String(args[0])); return fd },
    fstatSync: (...args: Parameters<typeof actual.fstatSync>) => faked(actual.fstatSync(...args), ids.fstat.get(ids.opened.get(args[0]) ?? '')),
    lstatSync: (...args: Parameters<typeof actual.lstatSync>) => faked(actual.lstatSync(...args)!, ids.lstat.get(String(args[0]))) }
})
afterEach(() => { holding.temporaries = false; ids.fstat.clear(); ids.lstat.clear(); ids.opened.clear(); vi.restoreAllMocks() })

describe('agent creation receipts', () => {
  // Task #3861 (stone7890's Mac, 11-06): the folder was owned by root, every status read threw CREATION_STORAGE_FAILED with nothing
  // else, and the start stayed Queued for hours. The error now names the folder and that it is a permissions problem.
  it.skipIf(process.getuid?.() === 0)('names the folder and the permissions when the account cannot open the receipts folder', () => {
    const { directory, receipts } = fixture()
    mkdirSync(directory, { mode: 0o700 })
    chmodSync(directory, 0o000)
    try {
      let thrown: unknown
      try { receipts.status(id) } catch (error) { thrown = error }
      expect(thrown).toBeInstanceOf(AgentCreationReceiptError)
      const error = thrown as AgentCreationReceiptError
      expect(error.code).toBe('CREATION_STORAGE_FAILED')
      expect(error.detail).toContain(directory)
      expect(error.detail).toMatch(/permission/i)
      expect(error.detail).toContain('mode 700')
      expect(error.detail).not.toMatch(/sudo/)
    } finally { chmodSync(directory, 0o700) }
  })

  it('gives no detail for a storage failure that is not about permissions', () => {
    const { directory, receipts } = fixture()
    mkdirSync(directory, { mode: 0o700 })
    writeFileSync(join(directory, `${id}.json`), '{not json', { mode: 0o600 })
    let thrown: unknown
    try { receipts.status(id) } catch (error) { thrown = error }
    expect((thrown as AgentCreationReceiptError).detail).toBeUndefined()
  })

  it('shares an in-flight launch and recovers its result after a lost reply and daemon restart', async () => {
    const { directory, receipts } = fixture()
    let finish!: (outcome: AgentCreationOutcome) => void
    const create = vi.fn(() => new Promise<AgentCreationOutcome>((resolve) => { finish = resolve }))
    const first = receipts.run(id, fingerprint, create)
    const retry = receipts.run(id, fingerprint, create)
    await Promise.resolve()
    expect(create).toHaveBeenCalledTimes(1)
    expect(receipts.status(id)).toEqual({ state: 'pending' })
    // A second daemon cannot claim a reservation whose result is still unknown.
    const other = new AgentCreationReceipts(directory)
    expect(await other.run(id, fingerprint, create)).toEqual({ state: 'unconfirmed' })
    finish({ state: 'created', agentId: 'agent-1' })
    expect(await first).toEqual({ state: 'created', agentId: 'agent-1' })
    expect(await retry).toEqual(await first)
    expect(await new AgentCreationReceipts(directory).run(id, fingerprint, create)).toEqual(await first)
    expect(create).toHaveBeenCalledTimes(1)
  })

  it('refuses changed settings on the same intent, but permits an explicit fresh intent', async () => {
    const { receipts } = fixture()
    const create = vi.fn(async () => ({ state: 'created' as const, agentId: 'agent-1' }))
    const first = receipts.run(id, fingerprint, create)
    const changed = creationFingerprint({ engine: 'codex', cwd: '/work' })
    expect(() => receipts.run(id, changed, create)).toThrow('CREATION_CONFLICT')
    await first
    expect(() => receipts.run(id, changed, create)).toThrow('CREATION_CONFLICT')
    await receipts.run('creation-intent-0002', changed, create)
    expect(create).toHaveBeenCalledTimes(2)
  })

  it('remembers known failures and refuses to retry an ambiguous exception', async () => {
    const { directory, receipts } = fixture()
    const refused = vi.fn(async () => ({ state: 'failed' as const, error: 'CWD_NOT_FOUND' }))
    await receipts.run(id, fingerprint, refused)
    expect(await new AgentCreationReceipts(directory).run(id, fingerprint, refused)).toEqual({ state: 'failed', error: 'CWD_NOT_FOUND' })
    expect(refused).toHaveBeenCalledTimes(1)
    const crashed = vi.fn(async () => { throw new Error('connection lost after spawn') })
    expect(await receipts.run('creation-intent-0002', fingerprint, crashed)).toEqual({ state: 'unconfirmed' })
    expect(await new AgentCreationReceipts(directory).run('creation-intent-0002', fingerprint, crashed)).toEqual({ state: 'unconfirmed' })
    expect(crashed).toHaveBeenCalledTimes(1)
  })

  it('keeps that no engine runs after a restart, which a launch nobody saw the end of does not say', async () => {
    const { directory, receipts } = fixture(), none: AgentCreationOutcome = { state: 'unconfirmed', reason: 'none' }
    expect(await receipts.run(id, fingerprint, async () => none)).toEqual(none)
    expect(new AgentCreationReceipts(directory).status(id)).toEqual(none)
  })

  it('retains the result in memory if completion cannot be saved, with a fail-closed reservation after restart', async () => {
    const { root, directory, receipts } = fixture()
    const moved = join(root, 'unavailable-disk')
    const create = vi.fn(async () => {
      renameSync(directory, moved)
      return { state: 'created' as const, agentId: 'agent-1' }
    })
    await receipts.run(id, fingerprint, create)
    expect(receipts.status(id)).toEqual({ state: 'created', agentId: 'agent-1' })
    renameSync(moved, directory)
    expect(await new AgentCreationReceipts(directory).run(id, fingerprint, create)).toEqual({ state: 'unconfirmed' })
    expect(create).toHaveBeenCalledTimes(1)
  })

  it('distinguishes missing from corrupt receipts and never launches without a valid reservation', async () => {
    const { directory, receipts } = fixture()
    const create = vi.fn(async () => ({ state: 'created' as const, agentId: 'agent-1' }))
    expect(receipts.status(id)).toEqual({ state: 'missing' })
    mkdirSync(directory, { mode: 0o700 })
    writeFileSync(join(directory, `${id}.json`), '{partial', { mode: 0o600 })
    expect(() => receipts.run(id, fingerprint, create)).toThrow('CREATION_STORAGE_FAILED')
    expect(() => receipts.run('../invalid-id', fingerprint, create)).toThrow('INVALID_CREATION_ID')
    expect(create).not.toHaveBeenCalled()
  })

  it('keeps launch settings out of private receipts and canonicalizes equivalent requests', async () => {
    const { directory, receipts } = fixture()
    const launch = { cwd: '/private/work', grid: { token: 'fixture-secret', url: 'https://example.invalid' } }
    const reordered = { grid: { url: 'https://example.invalid', token: 'fixture-secret' }, cwd: '/private/work' }
    expect(creationFingerprint(launch)).toEqual(creationFingerprint(reordered))
    await receipts.run(id, creationFingerprint(launch), async () => ({ state: 'created', agentId: 'agent-1' }))
    const file = join(directory, `${id}.json`)
    const text = readFileSync(file, 'utf8')
    expect(text).not.toContain('fixture-secret')
    expect(text).not.toContain('/private/work')
    expect(statSync(directory).mode & 0o777).toBe(0o700)
    expect(statSync(file).mode & 0o777).toBe(0o600)
  })
})


it('retains a fork handoff level through a daemon restart', async () => {
  const { directory, receipts } = fixture()
  await receipts.run(id, fingerprint, async () => ({ state: 'created', agentId: 'forked', level: 'handoff' }))
  const restarted = new AgentCreationReceipts(directory)
  expect(restarted.status(id)).toEqual({ state: 'created', agentId: 'forked', level: 'handoff' })
  const launch = vi.fn()
  expect(await restarted.run(id, fingerprint, launch)).toEqual({ state: 'created', agentId: 'forked', level: 'handoff' })
  expect(launch).not.toHaveBeenCalled()
})

it('retains the alias a clone got in through across a daemon restart', async () => {
  const { directory, receipts } = fixture()
  await receipts.run(id, fingerprint, async () => ({ state: 'created', agentId: 'cloned', clonedVia: { alias: 'gh-work' } }))
  expect(new AgentCreationReceipts(directory).status(id)).toEqual({ state: 'created', agentId: 'cloned', clonedVia: { alias: 'gh-work' } })
})

it('retains a fresh restart outcome through a daemon restart', async () => {
  const { directory, receipts } = fixture()
  const restart = vi.fn(async () => ({ state: 'created' as const, agentId: 'agent-1', resumed: false }))
  const intent = creationFingerprint({ operation: 'restart', agentId: 'agent-1' })
  await receipts.run(id, intent, restart)
  const recovered = new AgentCreationReceipts(directory)
  expect(recovered.status(id)).toEqual({ state: 'created', agentId: 'agent-1', resumed: false })
  expect(await recovered.run(id, intent, restart)).toEqual(recovered.status(id))
  expect(restart).toHaveBeenCalledTimes(1)
})

describe('recoverable undispatched creation intents', () => {
  const request = { kind: 'model-create', local: false, choices: { engine: 'claude', cwd: '/fixture/work', model: 'fixture-model' } }
  const held = { service: 'models', detail: 'Waiting for the selected model.' }
  const created = { state: 'created' as const, agentId: 'fixture-agent' }

  it('persists the current hold reason independently of dispatch authority', async () => {
    const { directory, receipts } = fixture()
    const nativeHold = { service: 'native', detail: 'Waiting for the engine installation.' }
    await receipts.runIntent(id, fingerprint, request, held, async (_request, authority) => {
      expect(authority.id).toBe(id)
      expect(authority.current()).toBe(true)
      authority.hold(nativeHold)
      return null
    })
    expect(new AgentCreationReceipts(directory).status(id)).toEqual({ state: 'pending', held: nativeHold })
    writeFileSync(join(directory, `${id}.hold`), 'corrupt status')
    expect(receipts.status(id)).toEqual({ state: 'pending', held })
    let current!: () => boolean
    expect(await receipts.runIntent(id, fingerprint, request, held, async (_request, authority) => {
      current = authority.current
      return async () => { expect(current()).toBe(true); return created }
    })).toEqual(created)
    expect(current()).toBe(false)
  })

  it('revokes a deferred callback when its receipt directory answers another id that rounds alike (#5007)', async () => {
    const { directory, receipts } = fixture()
    ids.fstat.set(directory, LARGE_INO); ids.lstat.set(directory, NEAR_INO)
    const effect = vi.fn(async () => created)
    const answer = await receipts.runIntent(id, fingerprint, request, held, async () => effect).catch((error) => error)
    expect(answer).toMatchObject({ code: 'CREATION_STORAGE_FAILED' })
    expect(effect).not.toHaveBeenCalled()
  })

  it('revokes preparation authority immediately when cancellation wins', async () => {
    const { directory, receipts } = fixture()
    await receipts.runIntent(id, fingerprint, request, held, async (_request, authority) => {
      expect(authority.current()).toBe(true)
      new AgentCreationReceipts(directory).cancelIntent(id)
      expect(authority.current()).toBe(false)
      authority.hold({ service: 'native', detail: 'This stale status must not be published.' })
      expect(fs.existsSync(join(directory, `${id}.hold`))).toBe(false)
      return async () => { throw Error('Must never dispatch') }
    })
    expect(receipts.status(id)).toEqual({ state: 'cancelled' })
  })

  it.each(['matching', 'conflicting', 'corrupt'])('revokes dispatch authority when a %s result appears during an effect', async kind => {
    const { directory, receipts } = fixture()
    let wasCurrent = true
    await expect(receipts.runIntent(id, fingerprint, request, held, async (_request, authority) => async () => {
      expect(authority.current()).toBe(true)
      const claim = JSON.parse(readFileSync(join(directory, `${id}.json.claim`), 'utf8'))
      const result = { fingerprint, token: kind === 'matching' ? claim.token : 'different-token', outcome: created }
      writeFileSync(join(directory, `${id}.json.result`), kind === 'corrupt' ? '{' : JSON.stringify(result), { mode: 0o600 })
      wasCurrent = authority.current()
      return { state: 'unconfirmed' }
    })).rejects.toThrow('CREATION_STORAGE_FAILED')
    expect(wasCurrent).toBe(false)
  })

  it('persists a held request, resumes it in another core and dispatches once across two cores', async () => {
    const { directory, receipts } = fixture()
    const offline = vi.fn(async () => null)
    expect(await receipts.runIntent(id, fingerprint, request, held, offline)).toEqual({ state: 'pending', held })
    const recovered = new AgentCreationReceipts(directory)
    expect(recovered.status(id)).toEqual({ state: 'pending', held })
    const found = []
    for await (const row of recovered.pendingIntents()) if (row) found.push(row)
    expect(found).toEqual([{ id, fingerprint, request, held }])
    let ready!: () => void
    const service = new Promise<void>(resolve => { ready = resolve })
    let finish!: (result: AgentCreationOutcome) => void
    const effect = vi.fn(() => new Promise<AgentCreationOutcome>(resolve => { finish = resolve }))
    const prepare = vi.fn(async (saved) => { expect(saved).toEqual(request); await service; return effect })
    const first = recovered.runIntent(id, fingerprint, request, held, prepare)
    const duplicate = recovered.runIntent(id, fingerprint, request, held, prepare)
    const competing = receipts.runIntent(id, fingerprint, request, held, prepare)
    expect(first).toBe(duplicate)
    ready()
    await vi.waitFor(() => expect(effect).toHaveBeenCalledOnce())
    expect(await competing).toEqual({ state: 'unconfirmed' })
    expect(recovered.status(id)).toEqual({ state: 'pending' })
    finish(created)
    expect(await first).toEqual(created)
    expect(new AgentCreationReceipts(directory).status(id)).toEqual(created)
    expect(await receipts.runIntent(id, fingerprint, request, held, prepare)).toEqual(created)
    expect(effect).toHaveBeenCalledOnce()
  })

  it('lets a durable cancellation beat an unresolved dependency without any effect', async () => {
    const { directory, receipts } = fixture()
    let ready!: () => void
    const service = new Promise<void>(resolve => { ready = resolve })
    const effect = vi.fn(async () => created)
    const running = receipts.runIntent(id, fingerprint, request, held, async () => { await service; return effect })
    expect(new AgentCreationReceipts(directory).cancelIntent(id)).toEqual({ state: 'cancelled' })
    ready()
    expect(await running).toEqual({ state: 'cancelled' })
    expect(effect).not.toHaveBeenCalled()
    expect(new AgentCreationReceipts(directory).status(id)).toEqual({ state: 'cancelled' })
  })

  it.each(['missing', 'corrupt', 'changed', 'directory', 'cancelled'])('revokes a deferred callback when its durable intent is %s', async change => {
    const { root, directory, receipts } = fixture()
    let ready!: () => void
    const service = new Promise<void>(resolve => { ready = resolve })
    const effect = vi.fn(async () => created)
    const running = receipts.runIntent(id, fingerprint, request, held, async () => { await service; return effect })
    const answer = running.catch(error => error)
    const file = join(directory, `${id}.json`)
    const bytes = readFileSync(file, 'utf8')
    if (change === 'directory') {
      renameSync(directory, join(root, 'old-receipts'))
      mkdirSync(directory, { mode: 0o700 })
      writeFileSync(file, bytes, { mode: 0o600 })
    } else if (change === 'corrupt') writeFileSync(file, '{')
    else if (change === 'changed') {
      const value = JSON.parse(bytes)
      value.request.changed = true
      value.checksum = creationFingerprint({ fingerprint: value.fingerprint, request: value.request, held: value.held })
      writeFileSync(file, JSON.stringify(value))
    } else {
      rmSync(file)
      if (change === 'cancelled') expect(new AgentCreationReceipts(directory).cancelIntent(id)).toEqual({ state: 'cancelled' })
    }
    ready()
    if (change === 'cancelled') expect(await answer).toEqual({ state: 'cancelled' })
    else expect(await answer).toMatchObject({ code: 'CREATION_STORAGE_FAILED' })
    expect(effect).not.toHaveBeenCalled()
  })

  it('keeps a cancel-before-create tombstone through restart and does not cancel a claimed effect', async () => {
    const { directory, receipts } = fixture()
    expect(receipts.cancelIntent(id)).toEqual({ state: 'cancelled' })
    const next = new AgentCreationReceipts(directory)
    const prepare = vi.fn()
    expect(await next.runIntent(id, fingerprint, request, held, prepare)).toEqual({ state: 'cancelled' })
    expect(await next.run(id, fingerprint, prepare)).toEqual({ state: 'cancelled' })
    expect(prepare).not.toHaveBeenCalled()
    let finish!: (result: AgentCreationOutcome) => void
    const effect = vi.fn(() => new Promise<AgentCreationOutcome>(resolve => { finish = resolve }))
    const running = next.runIntent(`${id}-next`, fingerprint, request, held, async () => effect)
    await vi.waitFor(() => expect(effect).toHaveBeenCalledOnce())
    expect(receipts.cancelIntent(`${id}-next`)).toEqual({ state: 'unconfirmed' })
    finish(created)
    expect(await running).toEqual(created)
    expect(receipts.cancelIntent(`${id}-next`)).toEqual(created)
  })

  it('never replays a claimed effect after an exception or a lost completion record', async () => {
    const { directory, receipts } = fixture()
    const effect = vi.fn(async () => { throw new Error('reply lost after project or terminal effect') })
    expect(await receipts.runIntent(id, fingerprint, request, held, async () => effect)).toEqual({ state: 'unconfirmed' })
    const restarted = new AgentCreationReceipts(directory)
    expect(await restarted.runIntent(id, fingerprint, request, held, async () => effect)).toEqual({ state: 'unconfirmed' })
    expect(effect).toHaveBeenCalledOnce()
    const other = `${id}-lost-result`
    await receipts.runIntent(other, fingerprint, request, held, async () => async () => {
      vi.mocked(fs.linkSync).mockImplementationOnce(() => { throw new Error('disk disconnected') })
      return created
    })
    expect(receipts.status(other)).toEqual(created)
    expect(new AgentCreationReceipts(directory).status(other)).toEqual({ state: 'unconfirmed' })
  })

  it('does not execute after a claim was linked but its directory sync failed', async () => {
    const { directory, receipts } = fixture()
    const effect = vi.fn(async () => created)
    const realSync = vi.mocked(fs.fsyncSync).getMockImplementation()
    const prepare = async () => {
      let calls = 0
      vi.mocked(fs.fsyncSync).mockImplementation(fd => {
        if (++calls === 3) throw new Error('directory sync failed after link')
        realSync!(fd)
      })
      return effect
    }
    await expect(receipts.runIntent(id, fingerprint, request, held, prepare)).rejects.toThrow('CREATION_STORAGE_FAILED')
    vi.mocked(fs.fsyncSync).mockImplementation(realSync!)
    expect(effect).not.toHaveBeenCalled()
    const other = new AgentCreationReceipts(directory)
    expect(await other.runIntent(id, fingerprint, request, held, prepare)).toEqual({ state: 'unconfirmed' })
    expect(effect).not.toHaveBeenCalled()
  })

  it.each(['claim-token', 'result-token', 'outcome', 'preexisting', 'missing-claim', 'cancel-kind', 'missing-all', 'missing-directory', 'tombstone', 'legacy'])('does not hide conflicting %s evidence beneath an unsaved local outcome', async conflict => {
    const { directory, receipts } = fixture()
    const effect = vi.fn(async () => {
      if (conflict === 'preexisting') {
        const claim = JSON.parse(readFileSync(join(directory, `${id}.json.claim`), 'utf8'))
        writeFileSync(join(directory, `${id}.json.result`), JSON.stringify({ ...claim, token: 'other-claim', outcome: created }), { mode: 0o600 })
      } else vi.mocked(fs.linkSync).mockImplementationOnce(() => { throw new Error('disk disconnected') })
      return created
    })
    if (conflict === 'preexisting') {
      await expect(receipts.runIntent(id, fingerprint, request, held, async () => effect)).rejects.toThrow('CREATION_STORAGE_FAILED')
    } else {
      expect(await receipts.runIntent(id, fingerprint, request, held, async () => effect)).toEqual(created)
      const claimFile = join(directory, `${id}.json.claim`)
      const claim = JSON.parse(readFileSync(claimFile, 'utf8'))
      if (conflict === 'claim-token') writeFileSync(claimFile, JSON.stringify({ ...claim, token: 'other-claim' }))
      else if (conflict === 'cancel-kind') writeFileSync(claimFile, JSON.stringify({ ...claim, kind: 'cancel' }))
      else if (['missing-claim', 'missing-all', 'tombstone', 'legacy'].includes(conflict)) {
        rmSync(claimFile)
        if (conflict === 'missing-all') rmSync(join(directory, `${id}.json`))
        if (conflict === 'tombstone') writeFileSync(join(directory, `${id}.json`), JSON.stringify({ version: 2, cancelled: true }))
        if (conflict === 'legacy') writeFileSync(join(directory, `${id}.json`), JSON.stringify({ version: 1, fingerprint, outcome: { state: 'pending' } }))
      }
      else if (conflict === 'missing-directory') rmSync(directory, { recursive: true })
      else writeFileSync(join(directory, `${id}.json.result`), JSON.stringify({ ...claim,
        token: conflict === 'result-token' ? 'other-claim' : claim.token,
        outcome: conflict === 'outcome' ? { state: 'created', agentId: 'different-agent' } : created }), { mode: 0o600 })
    }
    expect(() => receipts.status(id)).toThrow('CREATION_STORAGE_FAILED')
    await expect(async () => await receipts.runIntent(id, fingerprint, request, held, async () => effect)).rejects.toThrow('CREATION_STORAGE_FAILED')
    await expect(async () => await receipts.run(id, fingerprint, effect)).rejects.toThrow('CREATION_STORAGE_FAILED')
    expect(() => receipts.cancelIntent(id)).toThrow('CREATION_STORAGE_FAILED')
    expect(effect).toHaveBeenCalledOnce()
  })

  it('lets a slow successful dependency complete the original request after a prompt pending reply', async () => {
    vi.useFakeTimers()
    try {
      const { receipts } = fixture()
      const effect = vi.fn(async () => created)
      const prepare = vi.fn(async () => { await new Promise(resolve => setTimeout(resolve, 6_000)); return effect })
      const first = receipts.runIntent(id, fingerprint, request, held, prepare)
      await vi.advanceTimersByTimeAsync(5_000)
      expect(await first).toEqual({ state: 'pending', held })
      expect(receipts.status(id)).toEqual({ state: 'pending', held })
      expect(await receipts.runIntent(id, fingerprint, request, held, prepare)).toEqual({ state: 'pending', held })
      expect(prepare).toHaveBeenCalledOnce()
      await vi.advanceTimersByTimeAsync(1_000)
      expect(receipts.status(id)).toEqual(created)
      expect(effect).toHaveBeenCalledOnce()
    } finally { vi.useRealTimers() }
  })

  it('holds orphan results, missing intents and null records instead of repeating an effect', async () => {
    const { directory, receipts } = fixture()
    const effect = vi.fn(async () => created)
    const prepare = vi.fn(async () => effect)
    await receipts.runIntent(id, fingerprint, request, held, prepare)
    rmSync(join(directory, `${id}.json.claim`))
    const recovered = new AgentCreationReceipts(directory)
    expect(() => recovered.runIntent(id, fingerprint, request, held, prepare)).toThrow('CREATION_STORAGE_FAILED')
    expect(() => recovered.cancelIntent(id)).toThrow('CREATION_STORAGE_FAILED')
    rmSync(join(directory, `${id}.json`))
    expect(() => recovered.run(id, fingerprint, effect)).toThrow('CREATION_STORAGE_FAILED')
    expect(() => recovered.status(id)).toThrow('CREATION_STORAGE_FAILED')
    writeFileSync(join(directory, `${id}.json.result`), 'null', { mode: 0o600 })
    expect(() => recovered.runIntent(id, fingerprint, request, held, prepare)).toThrow('CREATION_STORAGE_FAILED')
    expect(effect).toHaveBeenCalledOnce()
    expect(prepare).toHaveBeenCalledOnce()
  })

  it('flushes new directory names before publishing and refuses an unavailable parent flush', async () => {
    const { directory, receipts } = fixture()
    const effect = vi.fn(async () => created)
    const prepare = vi.fn(async () => effect)
    vi.mocked(fs.fsyncSync).mockImplementationOnce(() => { throw new Error('parent not durable') })
    expect(() => receipts.runIntent(id, fingerprint, request, held, prepare)).toThrow('CREATION_STORAGE_FAILED')
    expect(prepare).not.toHaveBeenCalled()
    expect(effect).not.toHaveBeenCalled()
    expect(await new AgentCreationReceipts(directory).runIntent(id, fingerprint, request, held, prepare)).toEqual(created)
  })

  it('retains v1 exclusions and refuses changed, corrupt or oversized intent data', async () => {
    const { directory, receipts } = fixture()
    await receipts.run(id, fingerprint, async () => created)
    const prepare = vi.fn(async () => vi.fn())
    expect(await receipts.runIntent(id, fingerprint, request, held, prepare)).toEqual(created)
    expect(() => receipts.runIntent(id, creationFingerprint({ changed: true }), request, held, prepare)).toThrow('CREATION_CONFLICT')
    const other = `${id}-held`
    await receipts.runIntent(other, fingerprint, request, held, async () => null)
    expect(() => receipts.run(other, creationFingerprint({ changed: true }), vi.fn())).toThrow('CREATION_CONFLICT')
    expect(await receipts.run(other, fingerprint, vi.fn())).toEqual({ state: 'pending', held })
    writeFileSync(join(directory, `${other}.json.claim`), '{partial', { mode: 0o600 })
    expect(() => receipts.status(other)).toThrow('CREATION_STORAGE_FAILED')
    expect(() => receipts.runIntent(`${id}-huge`, fingerprint, { text: 'x'.repeat(262_144) }, held, prepare)).toThrow('CREATION_STORAGE_FAILED')
    const found = []
    for await (const item of receipts.pendingIntents()) if (item) found.push(item)
    expect(found).toEqual([])
    expect(prepare).not.toHaveBeenCalled()
  })
})

// The core scans for pending intents every minute, for its whole life. Each scan made the folder if it was missing
// and fsynced its parent even when it was there: an idle core's second largest cost (#3880, profiled 2026-11-10).
// A scan only reads.
describe('a scan for pending intents', () => {
  it('writes nothing to the disk, with no folder yet or with one', async () => {
    const { directory, receipts } = fixture()
    const scan = async () => { const found = []; for await (const item of receipts.pendingIntents()) if (item) found.push(item); return found }
    vi.mocked(fs.fsyncSync).mockClear()

    expect(await scan()).toEqual([])
    expect(fs.existsSync(directory), 'no folder made by a scan').toBe(false)
    mkdirSync(directory, { mode: 0o700 })
    expect(await scan()).toEqual([])
    expect(fs.fsyncSync).not.toHaveBeenCalled()
  })
})

describe('who created a launch', () => {
  const guest = 'kim@acme.io'
  const created = { state: 'created' as const, agentId: 'fixture-agent' }
  const done = async () => created

  it('records a guest on its receipt, pending and finished, and keeps it across a restart', async () => {
    const { directory, receipts } = fixture()
    let finish!: (outcome: AgentCreationOutcome) => void
    const run = receipts.run(id, fingerprint, () => new Promise<AgentCreationOutcome>((resolve) => { finish = resolve }), guest)
    expect(receipts.creator(id)).toBe(guest)
    expect(new AgentCreationReceipts(directory).creator(id)).toBe(guest)
    await Promise.resolve(); finish(created); await run
    expect(receipts.creator(id)).toBe(guest)
    expect(new AgentCreationReceipts(directory).creator(id)).toBe(guest)
    expect(new AgentCreationReceipts(directory).status(id)).toEqual(created)
  })

  it('reads a receipt that records no creator, an owner\'s launch or an unknown id, as the owner\'s', async () => {
    const { directory, receipts } = fixture()
    expect(receipts.creator(id)).toBeNull()
    await receipts.run(id, fingerprint, done)
    expect(receipts.creator(id)).toBeNull()
    writeFileSync(join(directory, `${id}-old.json`), JSON.stringify({ version: 1, fingerprint, outcome: created }))
    expect(receipts.creator(`${id}-old`)).toBeNull()
  })

  it('leaves an owner\'s receipt bytes as they were before the field existed', async () => {
    const { directory, receipts } = fixture()
    await receipts.run(id, fingerprint, done)
    expect(JSON.parse(readFileSync(join(directory, `${id}.json`), 'utf8'))).toEqual({ version: 1, fingerprint, outcome: created })
  })

  it('reads a creator that is not a name as damaged evidence', () => {
    const { directory, receipts } = fixture()
    mkdirSync(directory, { mode: 0o700 })
    writeFileSync(join(directory, `${id}.json`), JSON.stringify({ version: 1, fingerprint, guest: 7, outcome: created }), { mode: 0o600 })
    expect(() => receipts.creator(id)).toThrow('CREATION_STORAGE_FAILED')
  })

  it('refuses a guest an owner\'s intent or cancelled id, whatever the fingerprint, and reveals nothing of it', async () => {
    const { receipts } = fixture()
    const held = { service: 'models', detail: 'Waiting.' }
    await receipts.runIntent(id, fingerprint, { kind: 'x' }, held, async () => null)
    expect(() => receipts.run(id, fingerprint, vi.fn(), guest)).toThrow('CREATION_CONFLICT')
    receipts.cancelIntent(`${id}-gone`)
    expect(() => receipts.run(`${id}-gone`, fingerprint, vi.fn(), guest)).toThrow('CREATION_CONFLICT')
  })

  it('refuses a guest a tombstone written between its read and its reservation', () => {
    const { directory, receipts } = fixture()
    mkdirSync(directory, { mode: 0o700 })
    vi.spyOn(receipts as unknown as { read: () => unknown }, 'read').mockReturnValueOnce(null)
    writeFileSync(join(directory, `${id}.json`), JSON.stringify({ version: 2, cancelled: true }), { mode: 0o600 })
    expect(() => receipts.run(id, fingerprint, vi.fn(), guest)).toThrow('CREATION_CONFLICT')
  })
})

// Deleting a harness erases its words: the receipt that made it keeps its outcome, so a retried create still does
// not launch, but gives up the request it stored (task text, folder).
describe('scrubbing the receipt of a deleted harness', () => {
  const held = { service: 'native', detail: 'Waiting for the engine installation.' }
  const request = { kind: 'native-create-v1', input: { engine: 'openclaw', prompt: 'email zanzibarquokka', openclawLocal: '/run/skill-1' } }
  const createdBy = (agentId: string) => async () => async () => ({ state: 'created' as const, agentId })

  it('scrubs the request of the receipt that made a harness, keeps the receipt, and a retried create still does not launch', async () => {
    const { directory, receipts } = fixture()
    await receipts.runIntent(id, fingerprint, request, held, createdBy('a1'))
    expect(await receipts.scrubCreated('a1')).toBe(1)
    const saved = readFileSync(join(directory, `${id}.json`), 'utf8')
    expect(saved).not.toContain('zanzibarquokka')
    expect(saved).not.toContain('/run/skill-1')
    expect(JSON.parse(saved).request).toEqual({ scrubbed: true })
    const reopened = new AgentCreationReceipts(directory)
    expect(reopened.status(id)).toEqual({ state: 'created', agentId: 'a1' })
    const again = vi.fn()
    expect(await reopened.runIntent(id, fingerprint, request, held, again)).toEqual({ state: 'created', agentId: 'a1' })
    expect(again).not.toHaveBeenCalled()
    expect(await reopened.scrubCreated('a1')).toBe(0)
  })

  it('leaves another harness\'s receipt, a create that made none, and a legacy receipt as they are', async () => {
    const { directory, receipts } = fixture()
    await receipts.runIntent(`${id}-other`, fingerprint, request, held, createdBy('a2'))
    await receipts.runIntent(`${id}-pending`, fingerprint, request, held, async () => null)
    await receipts.runIntent(`${id}-failed`, fingerprint, request, held, async () => async () => ({ state: 'failed' as const, error: 'ENGINE_FAILED' }))
    await receipts.run(`${id}-legacy`, fingerprint, async () => ({ state: 'created', agentId: 'a1' }))
    const files = () => Object.fromEntries(fs.readdirSync(directory).sort().map(name => [name, readFileSync(join(directory, name), 'utf8')]))
    const before = files()
    expect(await receipts.scrubCreated('a1')).toBe(0)
    expect(files()).toEqual(before)
  })

  it('skips a receipt it cannot read and finds none in a folder not made yet', async () => {
    const { directory, receipts } = fixture()
    expect(await receipts.scrubCreated('a1')).toBe(0)
    await receipts.runIntent(id, fingerprint, request, held, createdBy('a1'))
    writeFileSync(join(directory, `${id}-damaged.json`), '{not json', { mode: 0o600 })
    writeFileSync(join(directory, 'not-a-creation-id.json'), '{}', { mode: 0o600 })
    expect(await receipts.scrubCreated('a1')).toBe(1)
  })

  it('a receipt that cannot be rewritten fails the scrub', async () => {
    const { directory, receipts } = fixture()
    await receipts.runIntent(id, fingerprint, request, held, createdBy('a1'))
    const before = readFileSync(join(directory, `${id}.json`), 'utf8')
    vi.mocked(fs.fsyncSync).mockImplementationOnce(() => { throw new Error('disk disconnected') })
    await expect(receipts.scrubCreated('a1')).rejects.toMatchObject({ code: 'CREATION_STORAGE_FAILED' })
    expect(readFileSync(join(directory, `${id}.json`), 'utf8')).toBe(before)
    expect(fs.readdirSync(directory).filter(name => name.endsWith('.tmp'))).toEqual([])
  })
})

// A first launch the guard held is launched again with the task it was made with (core/agents/restoreLaunch.ts): the
// receipt its row names keeps that task, a create's in its intent, a fork's beside its outcome. Only a receipt that
// made this launch, or may have, answers.
describe('the first task of the receipt that made a launch', () => {
  const held = { service: 'native', detail: 'Waiting for the engine installation.' }
  const intent = (input: Record<string, unknown> = { prompt: 'fix it' }, kind = 'native-create-v1') =>
    ({ kind, input: { engine: 'codex', cwd: '/work', ...input }, label: 'harness-codex-1', local: true })
  const forkOf = creationFingerprint({ operation: 'fork', agentId: 'source', name: null, prompt: 'fix it' })
  const createdFor = (agentId: string) => ({ state: 'created' as const, agentId })
  const saved = (directory: string, name = id) => JSON.parse(readFileSync(join(directory, `${name}.json`), 'utf8'))
  type Fixture = ReturnType<typeof fixture>
  type Answer = { task: string | null } | null
  /** An effect that runs until the test finishes it, and a promise of its start. */
  function running() {
    let started!: () => void, finish!: (outcome: AgentCreationOutcome) => void
    const start = new Promise<void>(resolve => { started = resolve })
    const effect = () => { started(); return new Promise<AgentCreationOutcome>(resolve => { finish = resolve }) }
    return { start, effect, finish: (outcome: AgentCreationOutcome) => finish(outcome) }
  }

  it.each(['create', 'fork'] as const)('a private first launch records one attempt for %s', async kind => {
    const { directory, receipts } = fixture()
    const other = kind === 'create' ? 'fork' : 'create'
    const ids = new Set<string>()
    for (const prompt of ['keep "$HOME" literal', null]) {
      const answer = { ok: true as const, session: { agentId: 'agent-a' }, level: 'native' as const }
      const launch = vi.fn(async (creationId?: string) => {
        expect(creationId).toMatch(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/)
        ids.add(creationId!)
        expect(saved(directory, creationId)).toMatchObject({ version: 1, computer: kind, outcome: { state: 'pending' } })
        const reopened = new AgentCreationReceipts(directory)
        expect(reopened.status(creationId!)).toEqual({ state: 'unconfirmed' })
        expect(reopened.firstLaunchTask(creationId!, 'agent-a', kind)).toEqual({ task: prompt })
        for await (const item of reopened.pendingIntents()) expect(item).toBeNull()
        return answer
      })
      expect(await receipts.runFirst(kind, prompt, launch)).toBe(answer)
      expect(launch).toHaveBeenCalledOnce()
      const creationId = launch.mock.calls[0][0]!
      expect(saved(directory, creationId)).toMatchObject({ computer: kind, outcome: { ...createdFor('agent-a'), level: 'native' } })
      const reopened = new AgentCreationReceipts(directory)
      expect(reopened.firstLaunchTask(creationId, 'agent-a', kind)).toEqual({ task: prompt })
      expect(reopened.firstLaunchTask(creationId, 'agent-a', other)).toBeNull()
      expect(reopened.firstLaunchTask(creationId, 'agent-b', kind)).toBeNull()
      expect(reopened.firstLaunchTask(id, 'agent-a', kind)).toBeNull()
      writeFileSync(join(directory, `${creationId}.json`), '{partial')
      expect(reopened.firstLaunchTask(creationId, 'agent-a', kind)).toBeNull()
    }
    expect(ids.size).toBe(2)
  })

  it.each(['storage failure', 'oversized receipt'])('a private reservation fails open only before dispatch: %s', async cause => {
    const { directory, receipts } = fixture()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    // The text alone fits, but its UTF-8 bytes plus the reservation exceed the reader's limit.
    const prompt = cause === 'oversized receipt' ? '界'.repeat(87_381) : 'private task'
    if (cause === 'storage failure') writeFileSync(directory, 'blocked', { mode: 0o600 })
    const answer = { ok: true as const, session: { agentId: 'agent-a' } }
    const launch = vi.fn(async (_creationId?: string) => answer)
    expect(await receipts.runFirst('create', prompt, launch)).toBe(answer)
    expect(launch).toHaveBeenCalledOnce()
    expect(launch.mock.calls[0][0]).toBeUndefined()
    expect(warn.mock.calls).toEqual([['[agent] create first launch · CREATION_STORAGE_FAILED']])
    if (cause === 'oversized receipt' && fs.existsSync(directory)) expect(fs.readdirSync(directory)).toEqual([])
  })

  it.each(['write failure', 'oversized outcome'])('keeps a private task after dispatch despite %s', async cause => {
    const { directory, receipts } = fixture()
    // The reservation fits, but replacing pending with the agent ID takes the saved outcome over the limit.
    const prompt = cause === 'oversized outcome' ? '界'.repeat(87_325) : 'fix it'
    const answer = { ok: true as const, session: { agentId: 'agent-a' } }
    const launch = vi.fn(async (_creationId?: string) => {
      if (cause === 'write failure') vi.mocked(fs.renameSync).mockImplementationOnce(() => { throw new Error('disk disconnected') })
      return answer
    })
    expect(await receipts.runFirst('create', prompt, launch)).toBe(answer)
    expect(launch).toHaveBeenCalledOnce()
    const creationId = launch.mock.calls[0][0]!
    expect(receipts.status(creationId)).toEqual(createdFor('agent-a'))
    expect(receipts.firstLaunchTask(creationId, 'agent-a', 'create')).toEqual({ task: prompt })
    expect(receipts.firstLaunchTask(creationId, 'agent-a', 'fork')).toBeNull()
    const reopened = new AgentCreationReceipts(directory)
    expect(reopened.status(creationId)).toEqual({ state: 'unconfirmed' })
    expect(reopened.firstLaunchTask(creationId, 'agent-a', 'create')).toEqual({ task: prompt })
  })

  it.each([{ computer: 'resume' }, { computer: 'fork', guest: 'guest-a' }])('rejects conflicting private launch evidence %j', fields => {
    const { directory, receipts } = fixture()
    mkdirSync(directory, { mode: 0o700 })
    writeFileSync(join(directory, `${id}.json`), JSON.stringify({
      version: 1, fingerprint, ...fields, firstTask: 'fix it', outcome: createdFor('agent-a'),
    }), { mode: 0o600 })
    expect(receipts.firstLaunchTask(id, 'agent-a', 'fork')).toBeNull()
  })

  it('returns the exact private launch refusal and records the failure', async () => {
    const { directory, receipts } = fixture()
    const refusal = { ok: false as const, error: 'SOURCE_NOT_FOUND', detail: 'Source closed' }
    const launch = vi.fn(async (_creationId?: string) => refusal)
    expect(await receipts.runFirst('fork', 'fix it', launch)).toBe(refusal)
    expect(launch).toHaveBeenCalledOnce()
    const creationId = launch.mock.calls[0][0]!
    const reopened = new AgentCreationReceipts(directory)
    expect(reopened.status(creationId)).toEqual({ state: 'failed', error: refusal.error, detail: refusal.detail })
    expect(reopened.firstLaunchTask(creationId, 'agent-a', 'fork')).toBeNull()
  })

  it('returns a private launch refusal without detail and records only its error', async () => {
    const { directory, receipts } = fixture()
    const refusal = { ok: false as const, error: 'SOURCE_NOT_FOUND' }
    const launch = vi.fn(async (_creationId?: string) => refusal)
    expect(await receipts.runFirst('fork', 'fix it', launch)).toBe(refusal)
    const creationId = launch.mock.calls[0][0]!
    const reopened = new AgentCreationReceipts(directory)
    expect(reopened.status(creationId)).toStrictEqual({ state: 'failed', error: 'SOURCE_NOT_FOUND' })
  })

  it('propagates a thrown private launch error without starting again', async () => {
    const { directory, receipts } = fixture()
    const error = new Error('connection lost after spawn')
    const launch = vi.fn(async (_creationId?: string) => { throw error })
    await expect(receipts.runFirst('create', null, launch)).rejects.toBe(error)
    expect(launch).toHaveBeenCalledOnce()
    expect(new AgentCreationReceipts(directory).status(launch.mock.calls[0][0]!)).toEqual({ state: 'unconfirmed' })
  })

  it('keeps a fork\'s first task with its reservation and its outcome, under the same fingerprint', async () => {
    const { directory, receipts } = fixture()
    const fork = running()
    const forked = receipts.run(id, forkOf, fork.effect, undefined, 'fix it')
    await fork.start
    expect(saved(directory)).toEqual({ version: 1, fingerprint: forkOf, firstTask: 'fix it', outcome: { state: 'pending' } })
    fork.finish(createdFor('agent-a'))
    expect(await forked).toEqual(createdFor('agent-a'))
    expect(saved(directory)).toEqual({ version: 1, fingerprint: forkOf, firstTask: 'fix it', outcome: createdFor('agent-a') })
    const again = vi.fn()
    expect(await new AgentCreationReceipts(directory).run(id, forkOf, again)).toEqual(createdFor('agent-a'))
    expect(again).not.toHaveBeenCalled()
    await receipts.run(`${id}-none`, forkOf, async () => createdFor('agent-a'))
    expect(saved(directory, `${id}-none`)).toEqual({ version: 1, fingerprint: forkOf, outcome: createdFor('agent-a') })
  })

  it.each([7, '', null])('refuses a fork receipt whose first task is not text (%j)', firstTask => {
    const { directory, receipts } = fixture()
    mkdirSync(directory, { mode: 0o700 })
    writeFileSync(join(directory, `${id}.json`), JSON.stringify({ version: 1, fingerprint: forkOf, firstTask, outcome: createdFor('agent-a') }), { mode: 0o600 })
    expect(() => receipts.status(id)).toThrow('CREATION_STORAGE_FAILED')
  })

  const createReached: [string, (at: Fixture, input?: Record<string, unknown>) => Promise<Answer>][] = [
    ['created for it', async ({ receipts }, input) => {
      await receipts.runIntent(id, fingerprint, intent(input), held, async () => async () => createdFor('agent-a'))
      return receipts.firstLaunchTask(id, 'agent-a', 'create')
    }],
    ['pending, its dispatch in flight', async ({ receipts }, input) => {
      const dispatch = running()
      const done = receipts.runIntent(id, fingerprint, intent(input), held, async () => dispatch.effect)
      await dispatch.start
      const answer = receipts.firstLaunchTask(id, 'agent-a', 'create')
      dispatch.finish(createdFor('agent-a'))
      await done
      return answer
    }],
    ['unconfirmed, claimed with no result', async ({ directory, receipts }, input) => {
      await receipts.runIntent(id, fingerprint, intent(input), held, async () => async () => {
        vi.mocked(fs.linkSync).mockImplementationOnce(() => { throw new Error('disk disconnected') })
        return createdFor('agent-a')
      })
      const restarted = new AgentCreationReceipts(directory)
      expect(restarted.status(id)).toEqual({ state: 'unconfirmed' })
      return restarted.firstLaunchTask(id, 'agent-a', 'create')
    }],
  ]
  it.each(createReached)('answers a create\'s first task from its intent, %s', async (_state, reach) => {
    expect(await reach(fixture())).toEqual({ task: 'fix it' })
  })
  it.each(createReached.flatMap(([state, reach]) =>
    ([['empty', { prompt: '' }], ['null', { prompt: null }], ['absent', {}]] as const).map(([prompt, input]) => [state, prompt, reach, input] as const)))(
    'answers no task for a create %s whose prompt is %s', async (_state, _prompt, reach, input) => {
      expect(await reach(fixture(), input)).toEqual({ task: null })
    })

  it.each<[string, (at: Fixture) => Promise<unknown>]>([
    ['created for another agent', ({ receipts }) => receipts.runIntent(id, fingerprint, intent(), held, async () => async () => createdFor('agent-b'))],
    ['failed', ({ receipts }) => receipts.runIntent(id, fingerprint, intent(), held, async () => async () => ({ state: 'failed', error: 'ENGINE_FAILED' }))],
    ['cancelled', async ({ receipts }) => { await receipts.runIntent(id, fingerprint, intent(), held, async () => null); receipts.cancelIntent(id) }],
    ['scrubbed', async ({ receipts }) => {
      await receipts.runIntent(id, fingerprint, intent(), held, async () => async () => createdFor('agent-a'))
      expect(await receipts.scrubCreated('agent-a')).toBe(1)
    }],
    ['missing', async () => {}],
    ['a model-create-v1 intent', ({ receipts }) => receipts.runIntent(id, fingerprint, intent(undefined, 'model-create-v1'), held, async () => async () => createdFor('agent-a'))],
    ['an intent with no input', ({ receipts }) => receipts.runIntent(id, fingerprint, { kind: 'native-create-v1', input: null }, held, async () => async () => createdFor('agent-a'))],
    ['a version 1 receipt', ({ receipts }) => receipts.run(id, fingerprint, async () => createdFor('agent-a'), undefined, 'fix it')],
    ['a corrupt file', async ({ directory }) => {
      mkdirSync(directory, { mode: 0o700 })
      writeFileSync(join(directory, `${id}.json`), '{partial', { mode: 0o600 })
    }],
  ])('answers nothing for a create from %s', async (_case, reach) => {
    const at = fixture()
    await reach(at)
    expect(at.receipts.firstLaunchTask(id, 'agent-a', 'create')).toBeNull()
  })

  const forkReached: [string, (at: Fixture, task?: string) => Promise<Answer>][] = [
    ['created for it', async ({ receipts }, task) => {
      await receipts.run(id, forkOf, async () => createdFor('agent-a'), undefined, task)
      return receipts.firstLaunchTask(id, 'agent-a', 'fork')
    }],
    ['created for it, its outcome kept in memory only', async ({ root, directory, receipts }, task) => {
      const moved = join(root, 'unavailable-disk')
      await receipts.run(id, forkOf, async () => { renameSync(directory, moved); return createdFor('agent-a') }, undefined, task)
      renameSync(moved, directory)
      expect(receipts.status(id)).toEqual(createdFor('agent-a'))
      return receipts.firstLaunchTask(id, 'agent-a', 'fork')
    }],
    ['pending, the fork in flight', async ({ receipts }, task) => {
      const fork = running()
      const done = receipts.run(id, forkOf, fork.effect, undefined, task)
      await fork.start
      const answer = receipts.firstLaunchTask(id, 'agent-a', 'fork')
      fork.finish(createdFor('agent-a'))
      await done
      return answer
    }],
    ['unconfirmed, read by a core after the one that forked', async ({ directory, receipts }, task) => {
      const fork = running()
      const done = receipts.run(id, forkOf, fork.effect, undefined, task)
      await fork.start
      const restarted = new AgentCreationReceipts(directory)
      expect(restarted.status(id)).toEqual({ state: 'unconfirmed' })
      const answer = restarted.firstLaunchTask(id, 'agent-a', 'fork')
      fork.finish(createdFor('agent-a'))
      await done
      return answer
    }],
  ]
  it.each(forkReached)('answers a fork\'s first task from its receipt, %s', async (_state, reach) => {
    expect(await reach(fixture(), 'fix it')).toEqual({ task: 'fix it' })
  })
  it.each(forkReached)('answers no task for a fork that had none, %s', async (_state, reach) => {
    expect(await reach(fixture())).toEqual({ task: null })
  })

  it.each<[string, (at: Fixture) => Promise<unknown>]>([
    ['failed', ({ receipts }) => receipts.run(id, forkOf, async () => ({ state: 'failed', error: 'SOURCE_NOT_FOUND' }), undefined, 'fix it')],
    ['created for another agent', ({ receipts }) => receipts.run(id, forkOf, async () => createdFor('agent-b'), undefined, 'fix it')],
    ['a version 2 intent', ({ receipts }) => receipts.runIntent(id, fingerprint, intent(), held, async () => async () => createdFor('agent-a'))],
    ['missing', async () => {}],
  ])('answers nothing for a fork from %s', async (_case, reach) => {
    const at = fixture()
    await reach(at)
    expect(at.receipts.firstLaunchTask(id, 'agent-a', 'fork')).toBeNull()
  })

  it('scrubs a deleted fork\'s first task, and still answers its outcome', async () => {
    const { directory, receipts } = fixture()
    await receipts.run(id, forkOf, async () => createdFor('agent-a'), undefined, 'fix it')
    await receipts.run(`${id}-other`, forkOf, async () => createdFor('agent-b'), undefined, 'fix it')
    expect(await receipts.scrubCreated('agent-a')).toBe(1)
    expect(readFileSync(join(directory, `${id}.json`), 'utf8')).not.toContain('fix it')
    expect(saved(directory)).toEqual({ version: 1, fingerprint: forkOf, outcome: createdFor('agent-a') })
    expect(new AgentCreationReceipts(directory).status(id)).toEqual(createdFor('agent-a'))
    expect(receipts.firstLaunchTask(id, 'agent-a', 'fork')).toEqual({ task: null })
    expect(saved(directory, `${id}-other`).firstTask).toBe('fix it')
    expect(await receipts.scrubCreated('agent-a')).toBe(0)
  })

  // A fork whose outcome could not be written keeps it, task and all, in memory (`unsaved`): the scrub drops it there too.
  it('scrubs the first task of a fork whose outcome was kept in memory only', async () => {
    const { root, directory, receipts } = fixture()
    const moved = join(root, 'unavailable-disk')
    await receipts.run(id, forkOf, async () => { renameSync(directory, moved); return createdFor('agent-a') }, undefined, 'fix it')
    renameSync(moved, directory)
    expect(await receipts.scrubCreated('agent-a')).toBe(1)
    expect(receipts.firstLaunchTask(id, 'agent-a', 'fork')).toEqual({ task: null })
    expect(readFileSync(join(directory, `${id}.json`), 'utf8')).not.toContain('fix it')
    expect(receipts.status(id)).toEqual(createdFor('agent-a'))
    expect(await receipts.scrubCreated('agent-a')).toBe(0)
  })
})

// Windows throws EBUSY or EPERM removing a temporary it still holds: thrown from a write's `finally`, that replaced the
// error that failed the write, or failed a write that had succeeded (removeQuietly, lib/removePath.ts). The temporary is
// left behind instead, and no reader takes it for a receipt.
describe('a receipt whose temporary Windows still holds', () => {
  const request = { kind: 'model-create', local: false, choices: { engine: 'claude', cwd: '/fixture/work' } }
  const held = { service: 'models', detail: 'Waiting for the selected model.' }
  const created = { state: 'created' as const, agentId: 'fixture-agent' }
  const refused = () => Object.assign(new Error('refused'), { code: 'EACCES' })
  const temporaries = (directory: string) => fs.readdirSync(directory).filter(name => name.endsWith('.tmp'))

  it('a receipt whose write is refused fails as refused, the folder named', () => {
    const { directory, receipts } = fixture()
    holding.temporaries = true
    vi.mocked(fs.linkSync).mockImplementationOnce(() => { throw refused() })
    let thrown: unknown
    try { receipts.cancelIntent(id) } catch (error) { thrown = error }
    expect(thrown).toBeInstanceOf(AgentCreationReceiptError)
    expect((thrown as AgentCreationReceiptError).detail).toContain(directory)
    expect(temporaries(directory)).toHaveLength(1)
  })

  it('a receipt is saved, and the temporaries left are no receipt to a scan or a scrub', async () => {
    const { directory, receipts } = fixture()
    holding.temporaries = true
    expect(await receipts.runIntent(id, fingerprint, request, held, async () => null)).toEqual({ state: 'pending', held })
    const other = `${id}-created`
    expect(await receipts.runIntent(other, fingerprint, request, held, async () => async () => created)).toEqual(created)
    // Each intent's own, then the other's claim and result.
    expect(temporaries(directory)).toHaveLength(4)
    const found = []
    for await (const item of receipts.pendingIntents()) if (item) found.push(item)
    expect(found).toEqual([{ id, fingerprint, request, held }])
    expect(await receipts.scrubCreated('fixture-agent')).toBe(1)
  })

  it('a hold whose write is refused throws the refusal', async () => {
    const { directory, receipts } = fixture()
    let thrown: unknown
    await receipts.runIntent(id, fingerprint, request, held, async (_request, authority) => {
      holding.temporaries = true
      vi.mocked(fs.renameSync).mockImplementationOnce(() => { throw refused() })
      try { authority.hold({ service: 'native', detail: 'Waiting for the engine installation.' }) } catch (error) { thrown = error }
      return null
    })
    expect(thrown).toMatchObject({ code: 'EACCES' })
    expect(temporaries(directory)).toHaveLength(1)
  })

  it('a scrub whose rewrite is refused fails as refused, the folder named', async () => {
    const { directory, receipts } = fixture()
    await receipts.runIntent(id, fingerprint, request, held, async () => async () => created)
    holding.temporaries = true
    vi.mocked(fs.renameSync).mockImplementationOnce(() => { throw refused() })
    await expect(receipts.scrubCreated('fixture-agent')).rejects.toMatchObject({ code: 'CREATION_STORAGE_FAILED', detail: expect.stringContaining(directory) })
    expect(temporaries(directory)).toHaveLength(1)
  })
})

describe('sweep of private first launches', () => {
  const now = 1_800_000_000
  const day = 86_400
  const task = 'keep "$HOME" literal'

  function store() {
    const { directory, receipts } = fixture()
    mkdirSync(directory, { mode: 0o700 })
    vi.spyOn(Date, 'now').mockReturnValue(now * 1000)
    const file = (name: string) => join(directory, `${name}.json`)
    const age = (name: string, seconds: number) => fs.utimesSync(file(name), now - seconds, now - seconds)
    const save = (name: string, computer: 'create' | 'fork', outcome: AgentCreationOutcome | { state: 'pending' }, seconds = day + 1) => {
      writeFileSync(file(name), JSON.stringify({ version: 1, fingerprint, computer, firstTask: task, outcome }), { mode: 0o600 })
      age(name, seconds)
    }
    const snapshot = () => fs.readdirSync(directory).sort().map(name => [name, readFileSync(join(directory, name))] as const)
    return { directory, receipts, age, save, snapshot }
  }

  async function scan(receipts: AgentCreationReceipts) {
    // A private reservation must never give startup an intent to dispatch.
    for await (const entry of receipts.pendingIntents()) expect(entry).toBeNull()
  }

  it('keeps the last day of launches, including the exact boundary', async () => {
    const { directory, save, snapshot } = store()
    const outcome = { state: 'created' as const, agentId: 'agent-a' }
    save(`${id}-fresh`, 'create', outcome, 0)
    save(`${id}-boundary`, 'fork', outcome, day)
    const before = snapshot()
    save(`${id}-expired`, 'create', outcome, day + 1)
    const restarted = new AgentCreationReceipts(directory, () => [{}])
    await scan(restarted)
    expect(restarted.status(`${id}-expired`)).toEqual({ state: 'missing' })
    expect(snapshot()).toEqual(before)
  })

  it('keeps old private receipts when the registry is empty', async () => {
    const { directory, save, snapshot } = store()
    save(id, 'create', { state: 'pending' }, 7 * day)
    const before = snapshot()
    await scan(new AgentCreationReceipts(directory, () => []))
    expect(snapshot()).toEqual(before)
  })

  it('recovers the held task a week later and keeps the failed row until it closes', async () => {
    const { directory, save, snapshot } = store()
    const failed = `${id}-failed`
    save(id, 'fork', { state: 'created', agentId: 'held' }, 7 * day)
    save(failed, 'create', { state: 'created', agentId: 'failed' }, 7 * day)
    const rows = [{ creationId: id }, { creationId: failed }]
    const restarted = new AgentCreationReceipts(directory, () => rows)
    const before = snapshot()
    await scan(restarted)
    expect(snapshot()).toEqual(before)
    expect(restarted.firstLaunchTask(id, 'held', 'fork')).toEqual({ task })
    expect(restarted.status(failed)).toEqual({ state: 'created', agentId: 'failed' })
    rows.pop()
    await scan(restarted)
    expect(restarted.status(failed)).toEqual({ state: 'missing' })
    expect(restarted.firstLaunchTask(id, 'held', 'fork')).toEqual({ task })
  })

  it('continues to the next expired receipt when a file disappears during the scan', async () => {
    const { directory, save } = store()
    for (const suffix of ['a', 'b', 'c']) save(`${id}-${suffix}`, 'fork', { state: 'pending' })
    const cursor = new AgentCreationReceipts(directory, () => [{}]).pendingIntents()
    expect(await cursor.next()).toEqual({ done: false, value: null })
    // The directory batch already includes both remaining entries, in either order.
    fs.unlinkSync(join(directory, fs.readdirSync(directory)[0]))
    for await (const entry of cursor) expect(entry).toBeNull()
    expect(fs.readdirSync(directory)).toEqual([])
  })

  it.each([1, 1000])('restores the original files after %i confirmed launches, a closed failure, a deletion and an orphan', async count => {
    const { directory, receipts, save, age, snapshot } = store()
    const caller = { state: 'created' as const, agentId: 'caller' }
    await receipts.run(id, fingerprint, async () => caller, undefined, task)
    age(id, 30 * day)
    const original = snapshot()
    const began = performance.now()
    for (let n = 0; n < count; n++) {
      save(`${id}-${n}`, n % 2 ? 'fork' : 'create', { state: 'created', agentId: `agent-${n}` })
    }
    save(`${id}-closed`, 'create', { state: 'failed', error: 'ENGINE_DID_NOT_START' })
    save(`${id}-deleted`, 'fork', { state: 'created', agentId: 'deleted' })
    expect(await receipts.scrubCreated('deleted')).toBe(1)
    age(`${id}-deleted`, day + 1)
    save(`${id}-orphan`, 'create', { state: 'pending' })
    const setupMs = performance.now() - began
    const before = snapshot()
    expect(before).toHaveLength(count + 4)
    const restarted = new AgentCreationReceipts(directory, () => [{}])
    const startScan = performance.now()
    await scan(restarted)
    const scanMs = performance.now() - startScan
    const after = snapshot()
    const bytes = (files: typeof before) => files.reduce((sum, [, data]) => sum + data.length, 0)
    const retry = vi.fn()
    expect(await restarted.run(id, fingerprint, retry)).toEqual(caller)
    expect(retry).not.toHaveBeenCalled()
    const measurement = `setup ${setupMs.toFixed(2)} ms, scan ${scanMs.toFixed(2)} ms, ` +
      `${before.length} files (${bytes(before)} bytes) to ${after.length} files (${bytes(after)} bytes)`
    expect(after.length, measurement).toBe(original.length)
    expect(after).toEqual(original)
  })
})
