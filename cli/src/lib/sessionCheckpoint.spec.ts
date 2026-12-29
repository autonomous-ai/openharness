import { removeRegistryAgent } from '../testing/registryFixtures.js'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { link, lstat, mkdtemp, mkdir, readFile, readdir, rename, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { readdirSync } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { conversationKey } from './conversationIdentity.js'
import { reusableCheckpointFile, SessionCheckpointStore } from './sessionCheckpoint.js'
import { registry, type RegisteredSession } from './registry.js'
import * as secureState from './secureState.js'
import { sqliteReadAll } from './sqliteRead.js'
import { env } from '../config/env.js'
import { piSessionFolder } from './sessionSearch/externals/pi.js'
const faults = vi.hoisted(() => ({ wrote: undefined as ((path: string) => Promise<void>) | undefined }))
vi.mock('node:fs/promises', async importOriginal => {
  const real = await importOriginal<typeof import('node:fs/promises')>()
  return { ...real, rm: vi.fn(real.rm), rename: vi.fn(real.rename), open: async (...args: Parameters<typeof real.open>) => {
    const handle = await real.open(...args)
    if (String(args[0]).endsWith('.history.tmp')) {
      const write = handle.write.bind(handle)
      handle.write = (async (...values: Parameters<typeof write>) => {
        const result = await write(...values)
        const fault = faults.wrote; faults.wrote = undefined
        await fault?.(String(args[0]))
        return result
      }) as typeof handle.write
    }
    return handle
  } }
})
vi.mock('node:fs', async importOriginal => {
  const real = await importOriginal<typeof import('node:fs')>()
  return { ...real, readdirSync: vi.fn(real.readdirSync) }
})
vi.mock('./sqliteRead.js', () => ({ sqliteReadAll: vi.fn() }))
let root: string
let history: string
let directory: string
let row: RegisteredSession
let store: SessionCheckpointStore
const transcript = (body: string) => JSON.stringify({ type: 'session_meta', payload: { id: 'conversation', cwd: '/tmp', source: 'cli' } }) + '\n' + body
beforeEach(async () => {
  faults.wrote = undefined
  root = await mkdtemp(join(tmpdir(), 'harness-close-checkpoint-'))
  const home = join(root, 'profile')
  await mkdir(join(home, 'sessions'), { recursive: true, mode: 0o700 })
  history = join(home, 'sessions', 'conversation.jsonl')
  await writeFile(history, transcript('{"history":"retained conversation"}\n'), { mode: 0o600 })
  row = (await registry.openPendingAgent({ engine: 'codex', cwd: '/tmp', codexHome: home, runtimes: [{ backend: 'tmux', paneId: '%777' }] }))!
  Object.assign(row, { sessionId: 'conversation', transcriptPath: history })
  directory = join(root, 'checkpoints')
  store = new SessionCheckpointStore(directory)
})
afterEach(async () => { vi.restoreAllMocks(); for (const s of registry.list()) (await removeRegistryAgent(registry, s.agentId)); await rm(root, { recursive: true, force: true }) })
const manifest = async () => JSON.parse(await readFile(join(directory, (await readdir(directory)).find(f => /^[a-f0-9]{64}\.json$/.test(f))!), 'utf8'))

async function piSession() {
  const previousHome = env.PI_HOME
  env.PI_HOME = join(root, 'pi')
  // This fixture owns every possible source; never scan the developer's Pi store.
  const cwd = join(root, 'workspace'); await mkdir(cwd)
  Object.assign(row, { engine: 'pi', sessionId: 'preallocated-session', transcriptPath: null, cwd })
  const folder = join(env.PI_HOME, 'agent', 'sessions', piSessionFolder(row.cwd!))
  await mkdir(folder, { recursive: true })
  const path = join(folder, `2026-10-04T12-00-00-000Z_${row.sessionId}.jsonl`)
  return { path, restore: () => { env.PI_HOME = previousHome }, history: `${JSON.stringify({ type: 'session', version: 3, id: row.sessionId, cwd: row.cwd })}\n` }
}

it('checkpoints a Pi startup failure with an ID but no conversation file', async () => {
  const pi = await piSession()
  try {
    await expect(store.save(row)).rejects.toThrow('Could not save this terminal')
    const screen = 'Error: No API key found for the selected model.\nUnsent draft'
    await store.save(row, { screen })
    const saved = await manifest()
    expect(saved.source).toBeNull()
    expect(JSON.parse(await readFile(join(directory, saved.file), 'utf8'))).toMatchObject({
      engine: 'pi', sessionId: row.sessionId, screen,
    })
    await store.save(row, { screen: null }) // post-exit checkpoint
    expect(await manifest()).toEqual(saved)
  } finally { pi.restore() }
})

it.each(['before', 'during'] as const)('backs up a Pi transcript first written %s Close', async when => {
  const pi = await piSession()
  try {
    if (when === 'during') await store.save(row, { screen: 'Waiting for the first reply' })
    await writeFile(pi.path, pi.history)
    await store.save(row)
    const saved = await manifest()
    expect(saved.source).toBe(pi.path)
    expect(await readFile(join(directory, saved.file), 'utf8')).toBe(pi.history)
    expect(row.transcriptPath).toBeNull() // the captured registry row can still be stale
    await rm(pi.path)
    await expect(store.save(row, { screen: 'Still visible' })).rejects.toThrow('conversation file is unavailable')
    expect(await manifest()).toEqual(saved)
  } finally { pi.restore() }
})

it('closes a resumed Pi chat that never wrote a conversation file, keeping its screen', async () => {
  // Found on a real machine: a Pi chat stopped before its first reply and resumed carries resumeOnly,
  // an ID, no transcript path and no file anywhere. Close was refused for good ("conversation file is
  // unavailable") though there was no history to lose.
  const pi = await piSession()
  try {
    row.resumeOnly = true
    await expect(store.save(row)).rejects.toThrow('Could not save this terminal')
    await store.save(row, { screen: 'Waiting for the first reply' })
    const saved = await manifest()
    expect(saved.source).toBeNull()
    expect(JSON.parse(await readFile(join(directory, saved.file), 'utf8'))).toMatchObject({ engine: 'pi', screen: 'Waiting for the first reply' })
  } finally { pi.restore() }
})

it('still refuses a resumed Pi chat whose history file is gone once it was backed up', async () => {
  const pi = await piSession()
  try {
    await writeFile(pi.path, pi.history)
    await store.save(row)
    await rm(pi.path)
    row.resumeOnly = true
    await expect(store.save(row, { screen: 'Still visible' })).rejects.toThrow('conversation file is unavailable')
  } finally { pi.restore() }
})

it.each(['known', 'unreadable', 'ambiguous', 'unreadable store'] as const)('does not replace %s Pi history with only a screen', async state => {
  const pi = await piSession()
  try {
    if (state === 'known') row.transcriptPath = pi.path
    if (state === 'unreadable') await writeFile(pi.path, '{partial')
    if (state === 'unreadable store') {
      const folder = join(pi.path, '..')
      await rm(folder, { recursive: true })
      await writeFile(folder, 'not a directory')
    }
    if (state === 'ambiguous') {
      await writeFile(pi.path, pi.history)
      await writeFile(join(pi.path, '..', `other_${row.sessionId}.jsonl`), pi.history)
    }
    await expect(store.save(row, { screen: 'Visible terminal' })).rejects.toThrow()
    expect((await readdir(directory)).filter(file => file.endsWith('.history'))).toEqual([])
  } finally { pi.restore() }
})

it('does not back up a different Pi ID or a project with the same encoded folder', async () => {
  const pi = await piSession()
  try {
    const other = join(root, 'different-project'); await mkdir(other)
    await writeFile(pi.path, `${JSON.stringify({ type: 'session', id: row.sessionId, cwd: other })}\n`)
    await store.save(row, { screen: 'Startup screen' })
    expect((await manifest()).source).toBeNull()
    await writeFile(pi.path, `${JSON.stringify({ type: 'session', id: `other_${row.sessionId}`, cwd: row.cwd })}\n`)
    await store.save(row, { screen: 'Startup screen' })
    expect((await manifest()).source).toBeNull()
  } finally { pi.restore() }
})

it.each(['partial', 'ambiguous', 'workspace unavailable'] as const)('holds %s Pi evidence without changing an earlier checkpoint or screen', async state => {
  const pi = await piSession()
  try {
    await store.save(row, { screen: 'The original unsent draft' })
    const before = Object.fromEntries(await Promise.all((await readdir(directory)).map(async file => [file, await readFile(join(directory, file), 'utf8')])))
    const duplicate = join(pi.path, '..', `other_${row.sessionId}.jsonl`)
    if (state === 'partial') await writeFile(pi.path, '{partial')
    if (state === 'ambiguous') { await writeFile(pi.path, pi.history); await writeFile(duplicate, pi.history) }
    if (state === 'workspace unavailable') await writeFile(pi.path, JSON.stringify({ type: 'session', id: row.sessionId, cwd: join(root, 'missing-workspace') }) + '\n')
    await expect(store.save(row, { screen: 'A later unsent draft' })).rejects.toMatchObject({ code: 'IDENTITY_UNAVAILABLE' })
    const after = Object.fromEntries(await Promise.all((await readdir(directory)).map(async file => [file, await readFile(join(directory, file), 'utf8')])))
    expect(after).toEqual(before)
    await rm(duplicate, { force: true }); await writeFile(pi.path, pi.history)
    await store.save(row, { screen: 'A later unsent draft' })
    expect((await manifest()).source).toBe(pi.path)
  } finally { pi.restore() }
})

it('preserves a newly typed draft even when native history has not changed', async () => {
  await store.save(row, { screen: 'first draft' })
  const first = await manifest()
  await store.save(row, { screen: 'new unsent draft' })
  expect(await manifest()).toEqual(first)
  const screen = (await readdir(directory)).find(f => f.endsWith('.screen.json'))!
  expect(JSON.parse(await readFile(join(directory, screen), 'utf8')).screen).toBe('new unsent draft')
  expect((await stat(join(directory, screen))).mode & 0o777).toBe(0o600)
  await store.save(row)
  expect(JSON.parse(await readFile(join(directory, screen), 'utf8')).screen).toBe('new unsent draft')
})

it.each(['terminal', 'claude', 'codex'] as const)('requires a durable screen for unbound %s', async engine => {
  row.engine = engine; row.sessionId = ''; row.transcriptPath = null
  await expect(store.save(row)).rejects.toThrow('Could not save this terminal')
  await store.save(row, { screen: 'unsent work' })
  const before = await manifest()
  await store.save(row)
  expect(await manifest()).toEqual(before)
  expect(JSON.parse(await readFile(join(directory, before.file), 'utf8')).screen).toBe('unsent work')
})

it('retains the full native transcript with private permissions, independently of the original', async () => {
  await store.save(row)
  const saved = await manifest()
  const backup = join(directory, saved.file)
  expect(saved).toMatchObject({ version: 1, agentId: row.agentId, sessionId: row.sessionId, source: history })
  expect(await readFile(backup, 'utf8')).toBe(await readFile(history, 'utf8'))
  expect((await stat(backup)).mode & 0o777).toBe(0o600)
  expect((await stat(directory)).mode & 0o777).toBe(0o700)
  await rm(history)
  expect(await readFile(backup, 'utf8')).toContain('retained conversation')
})
it('retains a conversation larger than a copy chunk with exact bytes', async () => {
  const contents = transcript('long conversation\n'.repeat(25000))
  await writeFile(history, contents)
  await store.save(row)
  const saved = await manifest()
  expect(await readFile(join(directory, saved.file), 'utf8')).toBe(contents)
  expect(saved.bytes).toBe(Buffer.byteLength(contents))
})
it('reuses an unchanged checkpoint and replaces it only after a complete new save', async () => {
  await store.save(row)
  const first = await manifest()
  await store.save(row)
  expect(await manifest()).toEqual(first)
  await writeFile(history, transcript('{"history":"last flushed response"}\n'))
  await store.save(row)
  const last = await manifest()
  expect(last.file).not.toBe(first.file)
  expect(await readFile(join(directory, last.file), 'utf8')).toContain('last flushed response')
  expect((await readdir(directory)).filter(f => f.endsWith('.history'))).toEqual([last.file])
})
// NTFS reports no POSIX mode (every write bit is set, #4919), so on Windows a checkpoint is trusted by where it is.
it('reuses on Windows a checkpoint file NTFS reports with every write bit, in the data folder', async () => {
  const data = await mkdtemp(join(env.ADAPTER_DATA_DIR, 'checkpoints-'))
  try {
    const inside = join(data, 'kept.history')
    await writeFile(inside, 'conversation', { mode: 0o644 })
    expect(reusableCheckpointFile(inside, await lstat(inside), 'win32')).toBe(true)
    expect(reusableCheckpointFile(inside, await lstat(inside), 'linux')).toBe(false)
    const outside = join(root, 'outside.history')
    await writeFile(outside, 'conversation', { mode: 0o644 })
    expect(reusableCheckpointFile(outside, await lstat(outside), 'win32')).toBe(false)
    const linked = join(data, 'linked.history')
    await symlink(inside, linked)
    for (const platform of ['win32', 'linux'] as const) expect(reusableCheckpointFile(linked, await lstat(linked), platform)).toBe(false)
    const owned = join(data, 'private.history')
    await writeFile(owned, 'conversation', { mode: 0o600 })
    expect(reusableCheckpointFile(owned, await lstat(owned), 'linux')).toBe(true)
    await link(owned, join(data, 'second-link'))
    for (const platform of ['win32', 'linux'] as const) expect(reusableCheckpointFile(owned, await lstat(owned), platform)).toBe(false)
    expect(reusableCheckpointFile(inside, null, 'win32')).toBe(false)
  } finally { await rm(data, { recursive: true, force: true }) }
})
it.each(['missing', 'empty', 'outside profile', 'unbound'])('refuses %s history without destroying an earlier checkpoint', async mode => {
  await store.save(row)
  const saved = await manifest()
  if (mode === 'missing') await rm(history)
  if (mode === 'empty') await writeFile(history, '')
  if (mode === 'outside profile') row.transcriptPath = join(root, 'unrelated')
  if (mode === 'unbound') row.sessionId = ''
  await expect(store.save(row)).rejects.toThrow()
  expect(await manifest()).toEqual(saved)
  expect(await readFile(join(directory, saved.file), 'utf8')).toContain('retained conversation')
})
it('does not hide a corrupt manifest by discarding the last known checkpoint', async () => {
  await store.save(row)
  const saved = await manifest()
  const file = (await readdir(directory)).find(f => f.endsWith('.json'))!
  await writeFile(join(directory, file), '{incomplete')
  await expect(store.save(row)).rejects.toThrow('Could not back up')
  expect(await readFile(join(directory, saved.file), 'utf8')).toContain('retained conversation')
})
it.each(['opencode', 'kilo', 'hermes', 'devin'] as const)('exports %s through read-only SQLite, keeping the shared database intact', async engine => {
  row.engine = engine
  row.transcriptPath = null
  const sql = vi.mocked(sqliteReadAll).mockReset().mockImplementation(async (_db, query) => ({ ok: true, via: 'builtin', rows:
    query.includes('pragma_table_xinfo') ? [{ name: 'id', pk: 1 }, { name: 'message', pk: 0 }]
      : query.startsWith('WITH RECURSIVE candidate AS (') ? [{ page_n: 1, page_more: 0, page_big: 0, id: 'conversation', message: 'Stored in WAL' }]
        : [{ id: 'conversation', message: 'Stored in WAL' }] }))
  await store.save(row)
  const saved = JSON.parse(await readFile(join(directory, (await manifest()).file), 'utf8'))
  expect(JSON.stringify(saved)).toContain('Stored in WAL')
  expect(JSON.stringify(saved)).not.toContain('page_')
  // OpenCode first looks for its v2 tables (holding this session, here).
  const probes = engine === 'opencode' ? sql.mock.calls.splice(0, 2) : []
  expect(probes.map(([, query, params]) => [query, params ?? []])).toEqual(engine === 'opencode' ? [
    ["SELECT name FROM sqlite_master WHERE type='table' AND name='session_v2';", []],
    ['SELECT id FROM session_v2 WHERE id = ?;', ['conversation']],
  ] : [])
  // Then the one-row table by SELECT *, each conversation table by its columns, then its pages (#4188); every read but
  // the columns' is of this conversation. Kilo reads `message` and `part`.
  const calls = sql.mock.calls.map(([, query, params]) => [query.split(' ').slice(0, 3).join(' '), params])
  const paged = [['SELECT name, pk', [expect.any(String)]], ['WITH RECURSIVE candidate', ['conversation']]]
  expect(calls).toEqual([['SELECT * FROM', ['conversation']], ...paged, ...(engine === 'kilo' ? paged : [])])
})
it('treats a locked or missing database as a save failure, never an empty successful backup', async () => {
  row.engine = 'hermes'
  vi.mocked(sqliteReadAll).mockResolvedValue({ ok: false, reason: 'transient' })
  await expect(store.save(row)).rejects.toThrow('Could not read')
  expect(await readdir(directory)).toEqual([])
  // OpenCode's look for its v2 tables fails the same way, whether at the table or at this session.
  row.engine = 'opencode'
  await expect(store.save(row)).rejects.toThrow('Could not read')
  vi.mocked(sqliteReadAll).mockReset().mockResolvedValueOnce({ ok: true, via: 'builtin', rows: [{ name: 'session_v2' }] })
    .mockResolvedValueOnce({ ok: false, reason: 'transient' })
  await expect(store.save(row)).rejects.toThrow('Could not read')
  expect(await readdir(directory)).toEqual([])
})

it('rebuilds a missing backup and refuses a missing terminal snapshot', async () => {
  await store.save(row)
  await rm(join(directory, (await manifest()).file))
  await store.save(row)
  expect(await readFile(join(directory, (await manifest()).file), 'utf8')).toContain('retained conversation')
  row.engine = 'terminal'; row.sessionId = ''
  await store.save(row, { screen: 'draft' })
  for (const file of await readdir(directory)) if (file.endsWith('.history')) await rm(join(directory, file))
  await expect(store.save(row)).rejects.toThrow('Could not save this terminal')
})
it('refuses an unset conversation path instead of inventing an empty checkpoint', async () => {
  row.transcriptPath = null
  await expect(store.save(row)).rejects.toThrow('conversation file is unavailable')
})
it('rejects a transcript changed during copy and retains the last committed backup', async () => {
  await store.save(row)
  const previous = await manifest()
  await writeFile(history, transcript('new turn\n'))
  faults.wrote = async () => {
    await writeFile(history, transcript('a response arrived while copying\n'))
  }
  await expect(store.save(row)).rejects.toThrow('changed while saving')
  expect(await manifest()).toEqual(previous)
  expect(await readFile(join(directory, previous.file), 'utf8')).toContain('retained conversation')
})
it('rejects a checkpoint that gained an unexpected hard link before commit', async () => {
  faults.wrote = async target => {
    await link(target, join(root, 'unexpected-link'))
  }
  await expect(store.save(row)).rejects.toThrow('Could not back up')
  expect((await readdir(directory)).some(file => file.endsWith('.json'))).toBe(false)
})
it('keeps a successful new checkpoint when cleanup of the older copy fails', async () => {
  await store.save(row)
  const before = await manifest()
  await writeFile(history, transcript('new conversation state\n'))
  vi.mocked(rm).mockRejectedValueOnce(new Error('file busy'))
  await store.save(row)
  const after = await manifest()
  expect(after.file).not.toBe(before.file)
  expect(await readFile(join(directory, after.file), 'utf8')).toContain('new conversation state')
})
it('reports the save failure even if cleanup also fails', async () => {
  row.transcriptPath = null
  vi.mocked(rm).mockRejectedValueOnce(new Error('temporary busy')).mockRejectedValueOnce(new Error('destination busy'))
  await expect(store.save(row)).rejects.toThrow('conversation file is unavailable')
})

/** The same conversation, carried into another home of its engine: the row's home and its file change together. */
async function moveToB(): Promise<void> {
  const home = join(root, 'other-profile')
  await mkdir(join(home, 'sessions'), { recursive: true, mode: 0o700 })
  row.transcriptPath = join(home, 'sessions', 'conversation.jsonl')
  row.codexHome = home
  await writeFile(row.transcriptPath, await readFile(history), { mode: 0o600 })
}

/** A checkpoint as releases before #5661 wrote it: the key held the row's home. Its files, the manifest last. */
async function earlierRelease(of: { agentId: string; sessionId: string; codexHome?: string | null }, parts = ['screen', 'history', 'manifest']): Promise<string[]> {
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const key = createHash('sha256').update(JSON.stringify([of.agentId, 'codex', of.codexHome ?? null, of.sessionId])).digest('hex')
  const file = `${key}-${randomUUID()}.history`
  const contents = await readFile(history), info = await stat(history, { bigint: true })
  const files: Record<string, [string, string]> = {
    screen: [`${key}.screen.json`, JSON.stringify({ version: 1, agentId: of.agentId, sessionId: of.sessionId, savedAt: 1, screen: 'an earlier draft' })],
    history: [file, contents.toString()],
    manifest: [`${key}.json`, JSON.stringify({ version: 1, agentId: of.agentId, sessionId: of.sessionId, engine: 'codex', codexHome: of.codexHome ?? null, savedAt: 1, source: history, file, bytes: contents.length,
      sourceSize: contents.length, sourceMtime: Number(info.mtimeMs), sourceInode: Number(info.ino), sourceKey: `${info.dev}:${info.ino}`, sourceCtime: String(info.ctimeNs) })],
  }
  for (const part of parts) await writeFile(join(directory, files[part][0]), files[part][1], { mode: 0o600 })
  return parts.map(part => files[part][0])
}
const draft = async () => JSON.parse(await readFile(join(directory, (await readdir(directory)).find(f => f.endsWith('.screen.json'))!), 'utf8')).screen
const purged = () => store.deletionFiles(row).map(path => path.slice(directory.length + 1)).sort()

it('keeps one checkpoint of a conversation saved in one home, then in another', async () => {
  await store.save(row, { screen: 'in the first home' })
  await moveToB()
  await store.save(row, { screen: 'in the second home' })
  expect(await readdir(directory)).toHaveLength(3)
  expect(await manifest()).toMatchObject({ source: row.transcriptPath, codexHome: row.codexHome })
  expect(await draft()).toBe('in the second home')
})

it.each(['before its move', 'after it'] as const)('replaces an earlier release\'s checkpoint, saved again %s', async when => {
  const before = await earlierRelease(row)
  if (when === 'before its move') await store.save(row, { screen: 'a newer draft' })
  else await store.save(row)
  expect((await readdir(directory)).filter(name => before.includes(name))).toEqual([])
  const saved = await manifest()
  expect(await readFile(join(directory, saved.file), 'utf8')).toContain('retained conversation')
  // A save without a screen keeps the draft the earlier release saved.
  expect(await draft()).toBe(when === 'before its move' ? 'a newer draft' : 'an earlier draft')
  await moveToB()
  await store.save(row)
  expect(await readdir(directory)).toHaveLength(3)
  expect(await draft()).toBe(when === 'before its move' ? 'a newer draft' : 'an earlier draft')
})

it('leaves an earlier release\'s checkpoint whole when the save that would replace it fails', async () => {
  await earlierRelease(row)
  await writeFile(history, transcript('new turn\n'))
  faults.wrote = async () => { await writeFile(history, transcript('a response arrived while copying\n')) }
  await expect(store.save(row)).rejects.toThrow('changed while saving')
  expect(await readdir(directory)).toHaveLength(3)
  expect(await readFile(join(directory, (await manifest()).file), 'utf8')).toContain('retained conversation')
  expect(await draft()).toBe('an earlier draft')
})

it.each(['rename', 'rm'] as const)('a purge still finds an earlier release\'s files that a save could not move (%s)', async step => {
  await earlierRelease(row)
  vi.mocked(step === 'rm' ? rm : rename).mockRejectedValueOnce(new Error('file busy'))
  await store.save(row)
  expect(purged()).toEqual((await readdir(directory)).sort())
  // What is left goes before the row changes home.
  await store.dropHome(row)
  expect(await draft()).toBe('an earlier draft')
  expect(await readdir(directory)).toHaveLength(3)
  await moveToB()
  expect(purged()).toEqual((await readdir(directory)).sort())
})

// The key is a hash: nothing on the row leads back to the home it left.
it('purges all an earlier release saved, the earlier conversations\' too, once the harness has left that home, and nothing of another', async () => {
  row.earlierSessionIds = ['an-earlier-conversation', 'one-never-saved']
  const earlier = { ...row, sessionId: 'an-earlier-conversation' }
  await earlierRelease(row)
  await earlierRelease(earlier)
  // A save that failed between the screen and the manifest left the screen alone.
  await earlierRelease({ ...row, sessionId: 'one-never-saved' }, ['screen'])
  const others = [
    ...await earlierRelease({ ...row, agentId: 'another-agent' }),
    ...await earlierRelease({ ...row, agentId: 'another-agent', codexHome: null }, ['screen']),
    ...await earlierRelease({ ...row, sessionId: 'another-conversation' }),
  ]
  await store.dropHome(row)
  expect(await readdir(directory)).toHaveLength(7 + others.length)
  await moveToB()
  expect(await readFile(store.deletionFiles(row)[1], 'utf8')).toContain('retained conversation')
  await store.save(row)
  const files = [row.sessionId, ...row.earlierSessionIds].flatMap(sessionId => store.deletionFiles({ ...row, sessionId }))
  expect(files).toHaveLength(7)
  for (const path of files) await rm(path)
  expect((await readdir(directory)).sort()).toEqual(others.sort())
})

it.each([0, 1, 2, 3])('leaves the home in a second try when the first stopped at step %i, and a purge between them finds every file', async step => {
  const before = await earlierRelease(row)
  const failing = [() => vi.spyOn(secureState, 'atomicWriteJson').mockImplementationOnce(() => { throw new Error('disk full') }),
    () => vi.mocked(rename).mockRejectedValueOnce(new Error('file busy')),
    () => vi.mocked(rename).mockImplementationOnce(vi.mocked(rename).getMockImplementation()!).mockRejectedValueOnce(new Error('file busy')),
    () => vi.mocked(rm).mockRejectedValueOnce(new Error('file busy'))]
  failing[step]!()
  await expect(store.dropHome(row)).rejects.toThrow()
  expect(purged()).toEqual((await readdir(directory)).sort())
  await store.dropHome(row)
  expect((await readdir(directory)).filter(name => before.includes(name))).toEqual([])
  expect(await readdir(directory)).toHaveLength(3)
  expect(await readFile(join(directory, (await manifest()).file), 'utf8')).toContain('retained conversation')
  expect(await draft()).toBe('an earlier draft')
})

// A downgrade saves under the home again, beside what this release had saved.
it.each([['older', 'the newer draft'], ['newer', 'an earlier draft']] as const)('keeps the last saved of two when the one under the home is %s', async (which, kept) => {
  await store.save(row, { screen: 'the newer draft' })
  const own = await manifest(), [, , name] = await earlierRelease(row), path = join(directory, name)
  const older = { ...JSON.parse(await readFile(path, 'utf8')), savedAt: which === 'older' ? own.savedAt - 1 : own.savedAt + 1 }
  await writeFile(path, JSON.stringify(older))
  await store.dropHome(row)
  expect(await readdir(directory)).toHaveLength(3)
  expect((await manifest()).savedAt).toBe(which === 'older' ? own.savedAt : older.savedAt)
  expect((await lstat(join(directory, (await manifest()).file))).isFile()).toBe(true)
  expect(await draft()).toBe(kept)
})

it('a purge still finds both histories when the older one could not be removed', async () => {
  await store.save(row)
  const own = await manifest(), [, , name] = await earlierRelease(row), path = join(directory, name)
  await writeFile(path, JSON.stringify({ ...JSON.parse(await readFile(path, 'utf8')), savedAt: own.savedAt + 1 }))
  vi.mocked(rm).mockRejectedValueOnce(new Error('file busy'))
  await expect(store.dropHome(row)).rejects.toThrow('file busy')
  expect(purged()).toEqual((await readdir(directory)).sort())
  await store.dropHome(row)
  expect(purged()).toHaveLength(3)
  expect(await readdir(directory)).toHaveLength(3)
})

it('has nothing to move of a harness that names no home, or was never saved', async () => {
  await store.dropHome(row)
  const unused = { ...row, codexHome: null, sessionId: '', transcriptPath: null }
  await store.save(unused, { screen: 'in the default home' })
  const before = await readdir(directory)
  await store.dropHome(unused)
  await store.dropHome({ ...row, agentId: 'another-agent' })
  expect(await readdir(directory)).toEqual(before)
})

it('removes nothing a replaced manifest names outside the checkpoints', async () => {
  const [, , name] = await earlierRelease(row)
  const saved = JSON.parse(await readFile(join(directory, name), 'utf8'))
  await writeFile(join(root, 'project.txt'), 'project files stay')
  await writeFile(join(directory, name), JSON.stringify({ ...saved, file: '../project.txt' }))
  await store.save(row)
  expect(await readFile(join(root, 'project.txt'), 'utf8')).toBe('project files stay')
  expect(await readdir(directory)).toContain(name)
})

// The folder keeps a checkpoint of each harness ever closed, and the core reads in line.
it.each(['codex', 'claude'] as const)('finds the files of a %s by its own keys, with no look at the folder or at another\'s', async engine => {
  const own: RegisteredSession = { ...row, agentId: 'agent', engine, codexHome: engine === 'codex' ? row.codexHome : null, sessionId: '', transcriptPath: null }
  await store.save(own, { screen: 'unsent work' })
  const [, , name] = await earlierRelease({ ...row, agentId: 'another-agent' })
  const read = vi.spyOn(secureState, 'readPrivateStateFile')
  vi.mocked(readdirSync).mockClear()
  expect(store.deletionFiles(own)).toHaveLength(2)
  expect(vi.mocked(readdirSync).mock.calls.filter(([path]) => path === directory)).toEqual([])
  expect(read.mock.calls.filter(([path]) => path.endsWith(name))).toEqual([])
})

it('a checkpoint of the same harness as another engine is not a Codex\'s, and does not stop its purge', async () => {
  const codex: RegisteredSession = { ...row, sessionId: '', transcriptPath: null }
  await store.save({ ...codex, engine: 'terminal', codexHome: null }, { screen: 'a shell' })
  expect(store.deletionFiles(codex)).toEqual([])
})

it('refuses to purge, or to leave its home with, a checkpoint of this harness it cannot read, or one that names another file', async () => {
  const [, , name] = await earlierRelease(row)
  const saved = await readFile(join(directory, name), 'utf8')
  for (const contents of ['{incomplete', JSON.stringify({ ...JSON.parse(saved), agentId: 'another-agent' })]) {
    await writeFile(join(directory, name), contents)
    expect(() => store.deletionFiles(row)).toThrow()
    await expect(store.dropHome(row)).rejects.toThrow()
  }
  await writeFile(join(directory, name), JSON.stringify({ ...JSON.parse(saved), file: `${'0'.repeat(64)}-${randomUUID()}.history` }))
  expect(() => store.deletionFiles(row)).toThrow('does not match this harness')
  await expect(store.dropHome(row)).rejects.toThrow('does not match this harness')
})

it('keeps a Claude Code checkpoint under the key earlier releases gave it', async () => {
  const claude: RegisteredSession = { ...row, agentId: 'agent', engine: 'claude', codexHome: null, sessionId: '', transcriptPath: null }
  await store.save(claude, { screen: 'unsent work' })
  // sha256 of ["agent","claude",null,""]
  expect(await readdir(directory)).toContain('d02fdbbce44821a3db6a506aa7c1e9fe8bda32de1990d62e471bd1c27f5612f3.json')
  expect(store.deletionFiles(claude)).toHaveLength(2)
})

it('still tells one conversation\'s copies in two homes apart', async () => {
  const before = conversationKey(row)
  await moveToB()
  expect(conversationKey(row)).not.toBe(before)
})
