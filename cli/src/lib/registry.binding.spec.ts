import { unbindRegistrySession } from '../testing/registryFixtures.js'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TRANSCRIPT_REPLACED } from '../engines/kit/identityScan.js'
import { notAFile } from '../testing/notAFile.js'
import { REGISTRY_WRITE_DEADLINE_MS } from './registryPersistence.js'
import { TRANSCRIPT_BACK } from './transcriptControls.js'

vi.mock('node:perf_hooks', async original => ({ ...await original<object>(), performance: { now: () => 0 } }))
vi.mock('./bootId.js', async original => ({ ...await original<object>(), currentBootId: () => 'fixture-boot', bootChanged: () => false }))
vi.mock('./processLiveness.js', async original => ({ ...await original<object>(),
  processLockIdentity: () => ({ startMarker: 'fixture-start', generationMarker: 'fixture-generation' }), lockOwnerAlive: () => true,
}))
const deadline = await vi.hoisted(() => import('../testing/registryDeadline.js'))
vi.mock('node:fs/promises', original => deadline.slowSyncFsPromises(original))
// Loads the module graph once, before any hook's time limit: cold, it takes seconds on a loaded machine. Each test
// still imports fresh modules (vi.resetModules), now from the warm transform cache.
await import('./registry.js')
let root: string, home: string, file: string, registry: typeof import('./registry.js')['registry']
const ids = ['aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa', 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb']
const header = (id: string) => JSON.stringify({ type: 'session_meta', payload: { id, cwd: root, source: 'cli' } }) + '\n'
const transcript = (index: number) => join(home, 'sessions', `rollout-${ids[index]}.jsonl`)
beforeEach(async () => {
  // No test here means the write deadline to pass: how fast this machine writes the registry never fails them.
  deadline.holdRegistryDeadline(REGISTRY_WRITE_DEADLINE_MS)
  root = realpathSync(mkdtempSync(join(tmpdir(), 'registry-binding-'))); home = join(root, 'codex'); file = join(root, 'data', 'registry.json')
  vi.stubEnv('ADAPTER_DATA_DIR', join(root, 'data')); vi.stubEnv('CODEX_HOME', home)
  mkdirSync(join(root, 'data')); mkdirSync(join(home, 'sessions'), { recursive: true })
  writeFileSync(join(root, 'data', 'engine-homes.json'), '{}')
  const rows = ids.map((id, index) => {
    writeFileSync(transcript(index), header(id))
    return { launcherId: `fixture-${index}`, engine: 'codex', sessionId: id, transcriptPath: transcript(index), tmuxPane: `%${index + 1}`,
      projectDir: 'fixture', cwd: root, processIdentity: null, registeredAt: 1, updatedAt: 1, lastHookAt: 1, lastTranscriptAt: 1 }
  })
  writeFileSync(file, JSON.stringify(rows), { mode: 0o600 })
  vi.resetModules(); ({ registry } = await import('./registry.js'))
  registry.load()
  await registry.flush()
})
afterEach(async () => { await registry.flush().catch(() => {}); vi.restoreAllMocks(); vi.doUnmock('../engines/transcriptBindings.js'); vi.unstubAllEnvs(); vi.resetModules(); rmSync(root, { recursive: true, force: true }) })

it.each(['', '{', 'wrong-id'])('holds a saved unreadable identity (%s), preserves its bytes, and retries without restarting', async text => {
  const before = readFileSync(file, 'utf8')
  writeFileSync(transcript(0), text === 'wrong-id' ? header(ids[1]!) : text)
  registry.load()
  expect(registry.byAgent('fixture-0')).toMatchObject({ sessionId: ids[0], transcriptPath: transcript(0), identityHold: expect.any(String) })
  expect(registry.byAgent('fixture-1')).toMatchObject({ sessionId: ids[1], transcriptPath: transcript(1) })
  expect(registry.byAgent('fixture-1')).not.toHaveProperty('identityHold')
  expect(readFileSync(file, 'utf8')).toBe(before)
  await expect((async () => (await registry.revalidateBinding('fixture-0')))()).rejects.toThrow()
  expect(registry.byAgent('fixture-0')?.sessionId).toBe(ids[0])
  writeFileSync(transcript(0), header(ids[0]!))
  expect((await registry.revalidateBinding('fixture-0'))).not.toHaveProperty('identityHold')
  expect(readFileSync(file, 'utf8')).toBe(before)
  rmSync(transcript(0))
  expect((await registry.revalidateBinding('fixture-0'))).toMatchObject({ sessionId: '', transcriptPath: null })
  expect(registry.bySession(ids[0]!)).toBeUndefined()
  expect(registry.bySession(ids[1]!)).toBeDefined()
})

it.skipIf(process.platform === 'win32')('a row whose transcript is not a regular file says the same words at load, at each pass and at a hook, until it is one', async () => {
  const before = readFileSync(file, 'utf8')
  notAFile(transcript(0)); registry.load()
  expect(registry.byAgent('fixture-0')).toMatchObject({ sessionId: ids[0], transcriptPath: transcript(0), identityHold: TRANSCRIPT_REPLACED })
  expect(registry.byAgent('fixture-1')).not.toHaveProperty('identityHold')
  await expect(registry.revalidateBinding('fixture-0')).rejects.toMatchObject({ message: TRANSCRIPT_REPLACED })
  await expect(registry.register({ engine: 'codex', sessionId: ids[0]!, transcriptPath: transcript(0), tmuxPane: '%1', cwd: root }))
    .rejects.toMatchObject({ message: TRANSCRIPT_REPLACED })
  expect(registry.byAgent('fixture-0')?.identityHold).toBe(TRANSCRIPT_REPLACED)
  expect(readFileSync(file, 'utf8')).toBe(before)
  rmSync(transcript(0)); writeFileSync(transcript(0), header(ids[0]!))
  expect(await registry.revalidateBinding('fixture-0')).not.toHaveProperty('identityHold')
})

it.skipIf(process.platform === 'win32')('a row held so keeps its conversation while nothing is at its path, in the same words, and goes on once its transcript is back', async () => {
  const before = readFileSync(file, 'utf8')
  notAFile(transcript(0)); registry.load()
  rmSync(transcript(0))
  for (let pass = 0; pass < 2; pass++) {
    await expect(registry.revalidateBinding('fixture-0')).rejects.toMatchObject({ code: 'IDENTITY_UNAVAILABLE', message: TRANSCRIPT_REPLACED })
    expect(registry.byAgent('fixture-0')).toMatchObject({ sessionId: ids[0], transcriptPath: transcript(0), identityHold: TRANSCRIPT_REPLACED })
  }
  expect(readFileSync(file, 'utf8')).toBe(before)
  writeFileSync(transcript(0), header(ids[0]!))
  const back = await registry.revalidateBinding('fixture-0')
  expect(back).toMatchObject({ sessionId: ids[0], transcriptPath: transcript(0), interpretationHold: TRANSCRIPT_BACK })
  expect(back).not.toHaveProperty('identityHold')
  registry.setIdentityHold('fixture-0', 'the binding file could not be read')
  expect(await registry.revalidateBinding('fixture-0')).toMatchObject({ interpretationHold: 'Waiting for transcript interpretation to recover.' })
})

it.each(['held for another cause, nothing at its path', 'held so, another conversation\'s sub-agent at its path'] as const)('a row is released as before: %s', async kind => {
  registry.setIdentityHold('fixture-0', kind.startsWith('held so') ? TRANSCRIPT_REPLACED : 'the binding file could not be read')
  if (!kind.startsWith('held so')) rmSync(transcript(0))
  else writeFileSync(transcript(0), JSON.stringify({ type: 'session_meta', payload: { id: ids[0], cwd: root,
    source: { subagent: { thread_spawn: { parent_thread_id: ids[1] } } } } }) + '\n')
  expect(await registry.revalidateBinding('fixture-0')).toMatchObject({ sessionId: '', transcriptPath: null })
})

it('restores every affected staged row when the shared root changes after file verification', async () => {
  const before = readFileSync(file, 'utf8')
  vi.doMock('../engines/transcriptBindings.js', async original => {
    const actual = await original<typeof import('../engines/transcriptBindings.js')>()
    return { ...actual, transcriptRootEvidence: (...args: Parameters<typeof actual.transcriptRootEvidence>) => {
      const proof = actual.transcriptRootEvidence(...args)
      return { ...proof, verify() {
        renameSync(join(home, 'sessions'), join(home, 'previous')); mkdirSync(join(home, 'sessions'))
        proof.verify()
      } }
    } }
  })
  vi.resetModules(); ({ registry } = await import('./registry.js')); registry.load()
  for (const [index, id] of ids.entries()) expect(registry.byAgent(`fixture-${index}`)).toMatchObject({ sessionId: id,
    transcriptPath: transcript(index), identityHold: expect.stringContaining('changed') })
  expect(readFileSync(file, 'utf8')).toBe(before)
})

it('holds only the row whose header changed while its sibling was staged', async () => {
  const before = readFileSync(file, 'utf8')
  vi.doMock('../engines/transcriptBindings.js', async original => {
    const actual = await original<typeof import('../engines/transcriptBindings.js')>()
    return { ...actual, savedTranscriptEvidence: (...args: Parameters<typeof actual.savedTranscriptEvidence>) => {
      const proof = actual.savedTranscriptEvidence(...args)
      if (args[1] === ids[1]) writeFileSync(transcript(0), header(ids[1]!))
      return proof
    } }
  })
  vi.resetModules(); ({ registry } = await import('./registry.js')); registry.load()
  expect(registry.byAgent('fixture-0')).toMatchObject({ sessionId: ids[0], transcriptPath: transcript(0), identityHold: expect.stringContaining('changed') })
  expect(registry.byAgent('fixture-1')).not.toHaveProperty('identityHold')
  expect(readFileSync(file, 'utf8')).toBe(before)
})

it('keeps holds transient and only retries bindings that still exist', async () => {
  expect(registry.setIdentityHold('missing', 'pending')).toBe(false)
  expect((await registry.revalidateBinding('missing'))).toBeNull()
  expect(registry.setIdentityHold('fixture-0', '')).toBe(true)
  expect(registry.byAgent('fixture-0')?.identityHold).toBe('Waiting for conversation identity.')
  expect(registry.setIdentityHold('fixture-0', 'x'.repeat(2000))).toBe(true)
  expect(registry.byAgent('fixture-0')?.identityHold).toHaveLength(1024)
  expect(registry.setIdentityHold('fixture-0', 'x'.repeat(2000))).toBe(false)
  expect(registry.setIdentityHold('fixture-0')).toBe(true)
  ;(await unbindRegistrySession(registry, ids[0]!))
  expect((await registry.revalidateBinding('fixture-0'))).toMatchObject({ sessionId: '', transcriptPath: null })
})

it.each(['same', 'absent', 'repaired'] as const)('never overwrites a peer binding while retrying %s evidence', async outcome => {
  const binding = await import('../engines/transcriptBindings.js')
  const peer = new (registry.constructor as new () => typeof registry)()
  peer.load()
  const original = registry.byAgent('fixture-0')!
  registry.setIdentityHold(original.agentId, 'waiting')
  if (outcome === 'absent') rmSync(transcript(0))
  if (outcome === 'repaired') {
    writeFileSync(transcript(0), JSON.stringify({ type: 'session_meta', payload: {
      id: 'cccccccc-3333-4333-8333-cccccccccccc', cwd: root,
      source: { subagent: { thread_spawn: { parent_thread_id: ids[0] } } },
    } }) + '\n')
    const parent = join(home, 'sessions', `rollout-${ids[0]}-parent.jsonl`)
    writeFileSync(parent, header(ids[0]!))
    await vi.waitFor(() => expect(binding.savedTranscriptEvidence('codex', ids[0]!, transcript(0), home).path).toBe(parent), { timeout: 3_000, interval: 25 })
  }
  const nextId = 'dddddddd-4444-4444-8444-dddddddddddd'
  const nextPath = join(home, 'sessions', `rollout-${nextId}.jsonl`)
  writeFileSync(nextPath, header(nextId))
  expect(await peer.register({ engine: 'codex', sessionId: nextId, transcriptPath: nextPath, tmuxPane: '%1', cwd: root })).not.toBeNull()
  const latest = readFileSync(file, 'utf8')
  // A parallel private fixture can change a shared ancestor during enumeration. Require a fresh
  // attempt to reach this exact durable-owner fence; an arbitrary native hold is not success.
  await vi.waitFor(async () => await expect((async () => (await registry.revalidateBinding(original.agentId)))()).rejects.toThrow('saved binding changed'), { timeout: 3_000, interval: 25 })
  expect(readFileSync(file, 'utf8')).toBe(latest)
  expect(registry.bySession(ids[0]!)).toBe(original)
  expect(original).toMatchObject({ sessionId: ids[0], transcriptPath: transcript(0), identityHold: 'waiting' })
  expect(peer.bySession(nextId)?.transcriptPath).toBe(nextPath)
  // Ordinary reconciliation can refresh the peer's commit because the failed retry changed no facts.
  ;(await registry.flush())
  expect(registry.byAgent(original.agentId)).toMatchObject({ sessionId: nextId, transcriptPath: nextPath })
  expect((await registry.revalidateBinding(original.agentId))?.sessionId).toBe(nextId)
})

it('commits a conclusive release inside a discovery batch before its callback continues', async () => {
  registry.setIdentityHold('fixture-0', 'waiting')
  rmSync(transcript(0))
  await registry.transaction(async () => {
    const saved = (await registry.revalidateBinding('fixture-0'))!
    expect(saved.sessionId).toBe('')
    expect(registry.bySession(ids[0]!)).toBeUndefined()
    expect(JSON.parse(readFileSync(file, 'utf8')).find((row: { agentId: string }) => row.agentId === saved.agentId).sessionId).toBe('')
    await Promise.resolve()
  })
})

it('rechecks native evidence while holding the registry write lock and publishes nothing on a failed fence', async () => {
  let retry = false, checked = false
  vi.doMock('../engines/transcriptBindings.js', async original => {
    const actual = await original<typeof import('../engines/transcriptBindings.js')>()
    return { ...actual, savedTranscriptEvidence: (...args: Parameters<typeof actual.savedTranscriptEvidence>) => {
      const proof = actual.savedTranscriptEvidence(...args)
      return { ...proof, verify() {
        if (retry) {
          checked = true
          expect(existsSync(`${file}.lock`)).toBe(true)
          writeFileSync(transcript(0), header(ids[1]!))
        }
        proof.verify()
      } }
    } }
  })
  vi.resetModules(); ({ registry } = await import('./registry.js')); registry.load()
  registry.setIdentityHold('fixture-0', 'waiting')
  const before = readFileSync(file, 'utf8')
  retry = true
  await expect((async () => (await registry.revalidateBinding('fixture-0')))()).rejects.toThrow()
  expect(checked).toBe(true)
  expect(readFileSync(file, 'utf8')).toBe(before)
  expect(registry.bySession(ids[0]!)).toMatchObject({ identityHold: 'waiting', transcriptPath: transcript(0) })
})

it('retains monotonic recovery authority through register and save, and never persists interpretation state', async () => {
  const { transcriptReadIdentity } = await import('../core/transcripts/readIdentity.js')
  const original = registry.byAgent('fixture-0')!, before = transcriptReadIdentity(original)
  registry.setIdentityHold(original.agentId, 'waiting')
  const held = original.evidenceRevision!
  ;(await registry.register({ engine: 'codex', sessionId: ids[0]!, transcriptPath: transcript(0), tmuxPane: '%1', cwd: root }))
  expect(registry.byAgent(original.agentId)).toMatchObject({ evidenceRevision: held, identityHold: 'waiting' })
  const recovered = (await registry.revalidateBinding(original.agentId))!
  expect(recovered.evidenceRevision).toBeGreaterThan(held)
  expect(recovered.interpretationHold).toBeTruthy()
  expect(transcriptReadIdentity(recovered)).not.toBe(before)
  ;(await registry.flush())
  expect(registry.byAgent(original.agentId)).toEqual(recovered)
  expect(recovered.interpretationHold).toBeTruthy()
  const persisted = JSON.parse(readFileSync(file, 'utf8'))[0]
  for (const field of ['identityHold', 'interpretationHold', 'evidenceRevision']) expect(persisted).not.toHaveProperty(field)
  expect(registry.setInterpretationHold('missing', held)).toBe(false)
  expect(registry.setInterpretationHold(original.agentId, held)).toBe(false)
  expect(registry.setInterpretationHold(original.agentId, recovered.evidenceRevision, 'retry reader')).toBe(true)
  expect(registry.byAgent(original.agentId)?.interpretationHold).toBe('retry reader')
  expect(registry.setInterpretationHold(original.agentId, recovered.evidenceRevision)).toBe(true)
  expect(registry.setInterpretationHold(original.agentId, recovered.evidenceRevision)).toBe(false)
  expect(registry.byAgent(original.agentId)?.interpretationHold).toBeUndefined()
})

it.each(['identity', 'interpretation', 'unbound'] as const)('does not transfer the old conversation’s %s obligation to a newly bound session', async hold => {
  const old = registry.byAgent('fixture-0')!
  if (hold === 'unbound') (await unbindRegistrySession(registry, old.sessionId))
  registry.setIdentityHold(old.agentId, 'old header incomplete')
  if (hold === 'interpretation') (await registry.revalidateBinding(old.agentId))
  const revision = registry.byAgent(old.agentId)!.evidenceRevision
  const id = 'eeeeeeee-5555-4555-8555-eeeeeeeeeeee', path = join(home, 'sessions', `rollout-${id}.jsonl`)
  writeFileSync(path, header(id))
  const result = (await registry.register({ engine: 'codex', sessionId: id, transcriptPath: path, tmuxPane: '%1', cwd: root }))!
  expect(result.isNew).toBe(true)
  // The staged commit replaces the binding in place and revokes every old read.
  expect(result.entry).toMatchObject({ sessionId: id, evidenceRevision: revision! + 1 })
  expect(result.entry.identityHold).toBeUndefined(); expect(result.entry.interpretationHold).toBeUndefined()
  const { createBinding } = await import('../core/agents/bind.js')
  const attachSession = vi.fn(async () => true)
  const binding = createBinding({ registry, attachSession, stoppedAgents: { save: vi.fn() },
    mirror: { inheritSummary: vi.fn() }, forgetSession: vi.fn(), clients: { send: vi.fn() },
    announceSession: vi.fn(), syncRecapPool: vi.fn(), followsLive: () => false,
  } as unknown as import('../core/agents/bind.js').BindDeps)
  await binding.handleRegistered(result.entry, { ...result, hookEvent: 'UserPromptSubmit' })
  expect(attachSession).toHaveBeenCalledWith(result.entry, true, false, hold === 'unbound')
})

// CLI 0.7.3 and 0.7.4 bound a Claude session before its transcript existed, and saved that row.
const claudeId = 'cccccccc-3333-4333-8333-cccccccccccc'
const claudeFile = () => join(root, 'claude', 'projects', '-work', `${claudeId}.jsonl`)
const claudeOpening = () => JSON.stringify({ type: 'user', sessionId: claudeId, cwd: root, isSidechain: false }) + '\n'
const claudePlaces = {
  'missing': () => mkdirSync(dirname(claudeFile()), { recursive: true }),
  'missing with its folder': () => mkdirSync(dirname(dirname(claudeFile())), { recursive: true }),
  'missing with its root': () => {},
  'a link': () => {
    mkdirSync(dirname(claudeFile()), { recursive: true })
    writeFileSync(join(root, 'outside.jsonl'), claudeOpening()); symlinkSync(join(root, 'outside.jsonl'), claudeFile())
  },
  'a dangling link': () => { mkdirSync(dirname(claudeFile()), { recursive: true }); symlinkSync(join(root, 'absent.jsonl'), claudeFile()) },
  'under a link': () => {
    mkdirSync(dirname(dirname(claudeFile())), { recursive: true }); mkdirSync(join(root, 'outside'))
    writeFileSync(join(root, 'outside', `${claudeId}.jsonl`), claudeOpening()); symlinkSync(join(root, 'outside'), dirname(claudeFile()))
  },
}
it.each(Object.keys(claudePlaces) as Array<keyof typeof claudePlaces>)(
  'keeps a saved Claude row whose transcript is %s, unbound and not held, until a hook names its written transcript', async place => {
    claudePlaces[place]()
    const rows = JSON.parse(readFileSync(file, 'utf8'))
    const processIdentity = { pid: 5103, startMarker: 'fixture-start', executable: '<claude>' }
    const runtimes = [{ backend: 'tmux', paneId: '%3' }]
    rows.push({ ...rows[0], agentId: 'fixture-claude', engine: 'claude', sessionId: claudeId, transcriptPath: claudeFile(), boundAt: 1,
      source: 'hook', projectDir: '-work', codexHome: null, runtimes, primaryRuntimeKey: rows[0].primaryRuntimeKey.replace('%1', '%3'), tmuxPane: '%3', processIdentity })
    writeFileSync(file, JSON.stringify(rows), { mode: 0o600 })
    vi.stubEnv('CLAUDE_PROJECTS_DIR', join(root, 'claude', 'projects'))
    vi.resetModules(); ({ registry } = await import('./registry.js'))
    registry.load(); await registry.flush()
    const kept = { agentId: 'fixture-claude', engine: 'claude', active: true, cwd: root, tmuxPane: '%3', runtimes, processIdentity, sessionId: '', transcriptPath: null, boundAt: null }
    expect(registry.byAgent('fixture-claude')).toMatchObject(kept)
    expect(registry.byAgent('fixture-claude')).not.toHaveProperty('identityHold')
    expect(registry.bySession(claudeId)).toBeUndefined()
    expect(registry.bySession(ids[0]!)).toBeDefined()
    // Saved that way: a second start reads the same row back.
    expect(JSON.parse(readFileSync(file, 'utf8'))).toContainEqual(expect.objectContaining(kept))
    registry.load()
    expect(registry.byAgent('fixture-claude')).toMatchObject(kept)
    const hook = { engine: 'claude' as const, sessionId: claudeId, transcriptPath: claudeFile(), tmuxPane: '%3', cwd: root, processIdentity }
    const early = (async () => await registry.register(hook))()
    if (place === 'a link' || place === 'under a link') expect(await early).toBeNull()
    else await expect(early).rejects.toThrow('the announced transcript is not yet available')
    expect(registry.byAgent('fixture-claude')).toMatchObject(kept)
    if (place.includes('link')) unlinkSync(place === 'under a link' ? dirname(claudeFile()) : claudeFile())
    mkdirSync(dirname(claudeFile()), { recursive: true }); writeFileSync(claudeFile(), claudeOpening())
    expect((await registry.register(hook))?.entry).toMatchObject({ agentId: 'fixture-claude', sessionId: claudeId, transcriptPath: claudeFile() })
    expect(registry.byAgent('fixture-claude')).not.toHaveProperty('identityHold')
  })
