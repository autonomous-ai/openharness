/** Current core authority and durable publication, using only disposable files and injected rows. */
import { randomUUID } from 'node:crypto'
import * as fs from 'node:fs'
import * as timers from 'node:timers/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { RegisteredSession } from '../lib/registry.js'
import type { PreparedHandoff } from '../lib/handoffAuthority.js'

vi.mock('node:fs', async original => ({ ...await original<object>() }))
vi.mock('node:timers/promises', async original => ({ ...await original<object>() }))
vi.mock('node:child_process', () => {
  const forbidden = () => { throw Error('Host binaries are forbidden in publication fixtures') }
  return { exec: forbidden, execSync: forbidden, execFile: forbidden, execFileSync: forbidden,
    spawn: forbidden, spawnSync: forbidden, fork: forbidden }
})
let root: string, cwd: string, data: string, row: RegisteredSession
const CHANGE = '1'.repeat(32)
beforeEach(() => {
  // The temp folder by its long name, as the publication's path checks name it: a runner's TEMP can be 8.3 (RUNNER~1),
  // which JS realpathSync keeps.
  root = fs.realpathSync.native(fs.mkdtempSync(join(tmpdir(), 'handoff-publication-')))
  cwd = join(root, 'project'); data = join(root, 'data')
  fs.mkdirSync(cwd, { mode: 0o700 }); fs.mkdirSync(data, { mode: 0o700 })
  row = { agentId: 'selected', engine: 'opencode', sessionId: 'ses-fixture', cwd, transcriptPath: null,
    registeredAt: 1, boundAt: 1, codexHome: null, hermesHome: null, processIdentity: null } as RegisteredSession
  vi.resetModules()
})
afterEach(() => { vi.restoreAllMocks(); vi.resetModules(); fs.rmSync(root, { recursive: true, force: true }) })
/** [privateFolder]: by default none runs, on every host: the Windows one spawns icacls, which this spec forbids
 *  (node:child_process above). The #4946 cases pass fakes; privateFolder.windows.real.spec.ts runs the real one. */
async function setup(git = false, privateFolder: (path: string, until: number) => Promise<void> = async () => {}) {
  const { createHandoffPublisher } = await import('./handoffPublication.js')
  const { handoffSessionFact, handoffExcludeText } = await import('../lib/handoffAuthority.js')
  const { NativeFiles } = await import('../engines/kit/nativeFiles.js')
  const { nativeFileKey } = await import('../engines/kit/nativePaths.js')
  const { handoffGitRoute } = await import('../lib/handoffGit.js')
  const { readHandoffFile } = await import('../lib/handoffFiles.js')
  const exclusion = join(cwd, '.git', 'info', 'exclude')
  if (git) { fs.mkdirSync(dirname(exclusion), { recursive: true, mode: 0o700 }); fs.writeFileSync(exclusion, '# retained\n', { mode: 0o600 }) }
  const files = new NativeFiles(), project = files.locate(cwd)!
  const old = git ? readHandoffFile(exclusion, 128 * 1024) : null
  const prepared: PreparedHandoff = { request: { agentId: row.agentId, changeId: CHANGE, targetEngine: 'claude' },
    sessions: [handoffSessionFact(row)], reads: [], project: { cwd, path: cwd, fileKey: nativeFileKey(project.info), route: files.paths.snapshot() },
    git: handoffGitRoute(cwd), result: { cwd, gitRepo: git, file: `.harness/handoff/selected-${CHANGE}.md`, degraded: git ? [] : ['git'] },
    documents: { markdown: 'The reviewed handoff\n', transcript: 'The reviewed transcript\n' },
    exclude: old && { path: exclusion, before: old.text, after: handoffExcludeText(old.text), version: old.version, route: old.route } }
  const rows = new Map([[row.agentId, row]])
  const deps = { directory: data, resolve: (id: string) => rows.get(id), ownedByOther: () => false, isRecentlyDeleted: () => false,
    privateFolder }
  const permit = { current: () => true }, publish = createHandoffPublisher(deps)
  return { prepared, permit, publish, deps, rows, exclusion, create: () => createHandoffPublisher(deps) }
}
/** The names ending in .stage the project's handoff folder holds. */
const stagesLeft = (): string[] => fs.readdirSync(join(cwd, '.harness', 'handoff')).filter(name => name.endsWith('.stage')).sort()
/** Another change of the same conversation: another handoff in the same project. */
function anotherChange(prepared: PreparedHandoff, changeId: string): PreparedHandoff {
  const next = structuredClone(prepared); next.request.changeId = changeId
  next.result.file = `.harness/handoff/selected-${changeId}.md`
  return next
}
/** A stage's name as a publication makes one: its id (a SHA-256, in hex), then a random UUID. */
const stageName = (id: string): string => `.${id}.${randomUUID()}.stage`
/** A handoff an earlier release published: its document, with [extra] more names, as its stages were linked. */
function earlierHandoff(extra: string[]): string {
  const folder = join(cwd, '.harness', 'handoff'), document = join(folder, `selected-${'f'.repeat(32)}.md`)
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 })
  fs.writeFileSync(document, 'An earlier handoff\n', { mode: 0o600 })
  for (const name of extra) fs.linkSync(document, join(folder, name))
  return document
}

it('makes the handoff folder private before it writes anything in it, and again on each publication (#4946)', async () => {
  const folder = join(cwd, '.harness', 'handoff'), seen: string[][] = []
  const ctx = await setup(false, async path => { seen.push([path, ...fs.readdirSync(path)]) })
  await expect(ctx.publish(ctx.prepared, ctx.permit)).resolves.toEqual(ctx.prepared.result)
  expect(seen).toEqual([[folder]])
  // A folder an earlier release wrote: made private again by the next handoff, with what is in it.
  const next = structuredClone(ctx.prepared); next.request.changeId = '2'.repeat(32)
  next.result.file = `.harness/handoff/selected-${next.request.changeId}.md`
  await expect(ctx.create()(next, ctx.permit)).resolves.toEqual(next.result)
  expect(seen).toHaveLength(2)
  expect(seen[1]![0]).toBe(folder)
  expect(seen[1]).toContain(`selected-${CHANGE}.md`)
})

it('the folder is made private within what the request has left (#4946)', async () => {
  let given: number | undefined
  const ctx = await setup()
  const publish = (await import('./handoffPublication.js')).createHandoffPublisher({ ...ctx.deps, now: () => 1_000, deadlineMs: 5_000,
    privateFolder: async (_path, until) => { given = until } })
  await expect(publish(ctx.prepared, ctx.permit)).resolves.toEqual(ctx.prepared.result)
  expect(given).toBe(6_000)
})

it('a folder it cannot make private holds the publication, with nothing written in it (#4946)', async () => {
  const { HandoffError } = await import('../lib/handoffAuthority.js')
  const folder = join(cwd, '.harness', 'handoff')
  const ctx = await setup(false, async () => { throw new HandoffError('HANDOFF_UNAVAILABLE') })
  await expect(ctx.publish(ctx.prepared, ctx.permit)).rejects.toMatchObject({ code: 'HANDOFF_UNAVAILABLE' })
  expect(fs.readdirSync(folder)).toEqual([])
})

it('makes a folder private on Windows only (#4946)', async () => {
  const { handoffPrivateFolder } = await import('./handoffPublication.js')
  expect(handoffPrivateFolder('darwin')).toBeUndefined()
  expect(handoffPrivateFolder('linux')).toBeUndefined()
  // This spec forbids spawning a program (node:child_process above): the Windows one's whoami cannot start, so it holds,
  // and says so in the core's log.
  const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
  fs.mkdirSync(join(cwd, '.harness', 'handoff'), { recursive: true })
  await expect(handoffPrivateFolder('win32')!(join(cwd, '.harness', 'handoff'), performance.now() + 5_000)).rejects.toMatchObject({ code: 'HANDOFF_UNAVAILABLE' })
  expect(warned).toHaveBeenCalledWith('[handoff] private folder · WHOAMI_FAILED')
})

/** A .gitignore an earlier publication left: one this publication did not write, so it flushes it (a file it wrote was
 *  flushed as it was written, and is not flushed again). */
function leftIgnore(): void {
  fs.mkdirSync(join(cwd, '.harness', 'handoff'), { recursive: true, mode: 0o700 })
  fs.writeFileSync(join(cwd, '.harness', 'handoff', '.gitignore'), '*\n', { mode: 0o600 })
}

it('a flush runs off the loop: a setImmediate callback runs while it is pending, and fsyncSync is never called', async () => {
  const ctx = await setup(), flush = fs.fsync, blocking = vi.spyOn(fs, 'fsyncSync')
  let release!: () => void, pending = false, pendingWhenRan: boolean | undefined
  const held = new Promise<void>(resolve => { release = resolve })
  vi.spyOn(fs, 'fsync').mockImplementation((fd, done) => { pending = true; void held.then(() => flush(fd, done)) })
  setImmediate(() => { pendingWhenRan = pending; release() })
  await expect(ctx.publish(ctx.prepared, ctx.permit)).resolves.toEqual(ctx.prepared.result)
  expect(pendingWhenRan).toBe(true)
  expect(blocking).not.toHaveBeenCalled()
})

it('a second publication of the same key while a flush is pending is BUSY', async () => {
  const ctx = await setup(), flush = fs.fsync
  let release!: () => void, started!: () => void
  const held = new Promise<void>(resolve => { release = resolve }), flushing = new Promise<void>(resolve => { started = resolve })
  vi.spyOn(fs, 'fsync').mockImplementation((fd, done) => { started(); void held.then(() => flush(fd, done)) })
  const first = ctx.publish(ctx.prepared, ctx.permit)
  // On Windows the first flush is the receipt's, a few turns in: Windows flushes no folder (lib/handoffPublication.ts `sync`).
  await flushing
  await expect(ctx.publish(ctx.prepared, ctx.permit)).rejects.toMatchObject({ code: 'BUSY' })
  release()
  expect(await first).toEqual(ctx.prepared.result)
})

async function slowFlush(kind: string) {
  const ctx = await setup(), open = fs.openSync, flush = fs.fsync
  if (kind === 'guard') leftIgnore()
  const paths = new Map<number, string>()
  let clock = 0, fired = false
  vi.spyOn(performance, 'now').mockImplementation(() => clock)
  ctx.permit.current = () => clock < 5_000
  vi.spyOn(fs, 'openSync').mockImplementation((...args) => { const fd = open(...args); paths.set(fd, String(args[0])); return fd })
  vi.spyOn(fs, 'fsync').mockImplementation((fd, done) => flush(fd, error => {
    const path = paths.get(fd)!
    if (!fired && (kind === 'directory' && path === data || kind === 'receipt' && path.endsWith('.tmp')
      || kind === 'stage' && path.endsWith('.stage') || kind === 'guard' && basename(path) === '.gitignore')) {
      fired = true; clock += 300
    }
    done(error)
  }))
  await expect(ctx.publish(ctx.prepared, ctx.permit)).resolves.toEqual(ctx.prepared.result)
  expect(fired).toBe(true)
  expect(fs.readFileSync(join(cwd, ctx.prepared.result.file!), 'utf8')).toBe(ctx.prepared.documents!.markdown)
  expect(await ctx.create()(ctx.prepared, ctx.permit)).toEqual(ctx.prepared.result)
}
it.each(['receipt', 'stage'])('rechecks the original facts after a slow %s flush', slowFlush)
// Windows flushes no folder, and no file the publication did not write, such as the .gitignore an earlier one left
// (lib/handoffPublication.ts `sync`): there is no such flush to slow.
it.skipIf(process.platform === 'win32').each(['directory', 'guard'])('rechecks the original facts after a slow %s flush', slowFlush)

async function replacedAfterFlush(kind: string) {
  const ctx = await setup(), open = fs.openSync, flush = fs.fsync, link = fs.linkSync, rename = fs.renameSync
  if (kind === 'guard') leftIgnore()
  const paths = new Map<number, string>()
  let clock = 0, fired = false, laterEffects = 0
  vi.spyOn(performance, 'now').mockImplementation(() => clock)
  ctx.permit.current = () => clock < 5_000
  vi.spyOn(fs, 'openSync').mockImplementation((...args) => { const fd = open(...args); paths.set(fd, String(args[0])); return fd })
  vi.spyOn(fs, 'linkSync').mockImplementation((from, to) => { if (fired) laterEffects++; link(from, to) })
  vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => { if (fired) laterEffects++; rename(from, to) })
  vi.spyOn(fs, 'fsync').mockImplementation((fd, done) => flush(fd, error => {
    const path = paths.get(fd)!
    if (!fired && (kind === 'directory' && path === data || kind === 'receipt' && path.endsWith('.tmp')
      || kind === 'stage' && path.endsWith('.stage') || kind === 'guard' && basename(path) === '.gitignore')) {
      // Replace a retained parent for directory/stage checks, and the exact file for receipt/guard checks.
      const target = kind === 'stage' ? dirname(path) : path
      const directory = fs.statSync(target).isDirectory(), content = directory ? null : fs.readFileSync(target)
      rename(target, target + '.retained')
      if (directory) fs.mkdirSync(target, { mode: 0o700 })
      else fs.writeFileSync(target, content!, { mode: 0o600 })
      fired = true; clock += 300
    }
    done(error)
  }))
  await expect(ctx.publish(ctx.prepared, ctx.permit)).rejects.toThrow()
  expect(fired).toBe(true); expect(laterEffects).toBe(0)
  expect(fs.existsSync(join(cwd, ctx.prepared.result.file!))).toBe(false)
}
it.each(['receipt'])('holds a replaced %s after a slow flush without further publication', replacedAfterFlush)
// Windows flushes no folder and no file the publication did not write (lib/handoffPublication.ts `sync`), so no directory
// or guard flush happens there; and it refuses to rename a folder while the stage in it is open, as it is while it flushes.
it.skipIf(process.platform === 'win32').each(['directory', 'stage', 'guard'])('holds a replaced %s after a slow flush without further publication',
  replacedAfterFlush)

async function recovers(fault: string) {
  const ctx = await setup(true), original = structuredClone(ctx.prepared)
  const open = fs.openSync, write = fs.writeFileSync, rename = fs.renameSync, link = fs.linkSync, flush = fs.fsync
  const paths = new Map<number, string>()
  let fired = false, reserved = false, committed = false, recoverySyncs = 0
  const interruption = () => { fired = true; return Object.assign(new Error('injected publication interruption'), { code: 'EIO' }) }
  const fail = () => { throw interruption() }
  vi.spyOn(fs, 'openSync').mockImplementation((...args: Parameters<typeof fs.openSync>) => {
    const fd = open(...args); paths.set(fd, String(args[0])); return fd
  })
  vi.spyOn(fs, 'writeFileSync').mockImplementation((...args: Parameters<typeof fs.writeFileSync>) => {
    const path = typeof args[0] === 'number' ? paths.get(args[0]) ?? '' : String(args[0])
    if (!fired && fault === 'reservation write' && path.includes('handoff-receipts') && path.endsWith('.tmp')) {
      write(args[0], '{'); fail()
    }
    if (!fired && fault === 'partial stage' && path.endsWith('.stage') && String(args[1]) === original.documents!.transcript) {
      write(args[0], 'The'); fail()
    }
    return write(...args)
  })
  vi.spyOn(fs, 'linkSync').mockImplementation((from, to) => {
    link(from, to)
    if (String(to).includes('handoff-receipts') && String(to).endsWith('.json')) reserved = true
    if (!fired && fault === 'transcript link' && String(to).endsWith('.transcript.md')) fail()
  })
  vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
    if (String(to).includes('handoff-receipts') && JSON.parse(fs.readFileSync(from, 'utf8')).committed) committed = true
    rename(from, to)
    if (!fired && fault === 'exclude rename' && to === ctx.exclusion) fail()
  })
  vi.spyOn(fs, 'fsync').mockImplementation((fd, done) => {
    const path = paths.get(fd)
    if (fired) recoverySyncs++
    if (!fired && (fault === 'reservation sync' && reserved && path === join(data, 'handoff-receipts')
      || fault === 'project directory sync' && path === cwd && fs.existsSync(join(cwd, '.harness'))
      || fault === 'committed receipt sync' && committed && path === join(data, 'handoff-receipts'))) return done(interruption())
    flush(fd, done)
  })
  await expect(ctx.publish(ctx.prepared, ctx.permit)).rejects.toThrow()
  expect(fired).toBe(true)
  expect(await ctx.create()(original, ctx.permit)).toEqual(original.result)
  expect(recoverySyncs).toBeGreaterThan(0)
  expect(fs.readFileSync(join(cwd, original.result.file!), 'utf8')).toBe(original.documents!.markdown)
  expect(fs.readFileSync(join(cwd, original.result.file!.replace(/\.md$/, '.transcript.md')), 'utf8')).toBe(original.documents!.transcript)
  expect(fs.readFileSync(ctx.exclusion, 'utf8')).toBe(original.exclude!.after)
  expect(await ctx.create()(original, ctx.permit)).toEqual(original.result)
  // The stages both attempts linked go once the handoff is durable. The partial one the first attempt never linked keeps
  // its one name, as only a stage with another name goes (#4959).
  expect(stagesLeft()).toHaveLength(fault === 'partial stage' ? 1 : 0)
}
it.each(['reservation write', 'partial stage', 'exclude rename', 'transcript link'])
('recovers the same intent after %s fails, including a fresh core instance', recovers)
// Each of these fails a folder's flush, and Windows flushes no folder (lib/handoffPublication.ts `sync`).
it.skipIf(process.platform === 'win32').each(['reservation sync', 'project directory sync', 'committed receipt sync'])
('recovers the same intent after %s fails, including a fresh core instance', recovers)

it('never adopts or overwrites a public file without its durable intent receipt', async () => {
  const ctx = await setup(), target = join(cwd, ctx.prepared.result.file!)
  fs.mkdirSync(dirname(target), { recursive: true, mode: 0o700 }); fs.writeFileSync(target, 'Someone else owns this', { mode: 0o600 })
  await expect(ctx.publish(ctx.prepared, ctx.permit)).rejects.toThrow()
  expect(fs.readFileSync(target, 'utf8')).toBe('Someone else owns this')
})

// Windows refuses to rename a folder while a file in it is open, as the stage is here.
it.skipIf(process.platform === 'win32')('does not write a staged descriptor opened under a temporarily substituted project directory', async () => {
  const ctx = await setup(), open = fs.openSync, folder = join(cwd, '.harness', 'handoff')
  let foreign: string | undefined
  vi.spyOn(fs, 'openSync').mockImplementation((...args) => {
    const name = String(args[0])
    if (foreign || !name.endsWith('.stage') || dirname(name) !== folder) return open(...args)
    fs.renameSync(folder, folder + '.retained'); fs.mkdirSync(folder, { mode: 0o700 })
    const fd = open(...args)
    fs.renameSync(folder, folder + '.foreign'); fs.renameSync(folder + '.retained', folder)
    foreign = name.replace(folder, folder + '.foreign')
    return fd
  })
  await expect(ctx.publish(ctx.prepared, ctx.permit)).rejects.toThrow()
  expect(foreign).toBeTypeOf('string')
  expect(fs.readFileSync(foreign!, 'utf8')).toBe('')
  expect(fs.existsSync(join(cwd, ctx.prepared.result.file!))).toBe(false)
  expect(await ctx.create()(ctx.prepared, ctx.permit)).toEqual(ctx.prepared.result)
})

it('holds changed public content and a changed project route on a completed retry', async () => {
  const ctx = await setup(), target = join(cwd, ctx.prepared.result.file!)
  await ctx.publish(ctx.prepared, ctx.permit)
  fs.writeFileSync(target, 'Changed after publication')
  await expect(ctx.create()(ctx.prepared, ctx.permit)).rejects.toThrow()
  expect(fs.readFileSync(target, 'utf8')).toBe('Changed after publication')
  fs.renameSync(cwd, cwd + '-original'); fs.mkdirSync(cwd)
  await expect(ctx.create()(ctx.prepared, ctx.permit)).rejects.toThrow()
  expect(fs.readdirSync(cwd)).toEqual([])
})

it.each(['directory', 'over limit', 'symlink'])('holds an exclusion that is %s before project writes', async fault => {
  const ctx = await setup(true)
  fs.renameSync(ctx.exclusion, ctx.exclusion + '.original')
  if (fault === 'directory') fs.mkdirSync(ctx.exclusion)
  if (fault === 'over limit') fs.writeFileSync(ctx.exclusion, 'x'.repeat(130 * 1024))
  if (fault === 'symlink') fs.symlinkSync(ctx.exclusion + '.original', ctx.exclusion)
  await expect(ctx.publish(ctx.prepared, ctx.permit)).rejects.toThrow()
  expect(fs.existsSync(join(cwd, '.harness'))).toBe(false)
  expect(fs.readFileSync(ctx.exclusion + '.original', 'utf8')).toBe('# retained\n')
})

it.each(['ignore changed', 'ignore removed', 'ignore replaced', 'exclude changed', 'exclude removed', 'exclude replaced'])
('holds completed publication when %s, preserving the changed filesystem', async fault => {
  const ctx = await setup(true)
  await ctx.publish(ctx.prepared, ctx.permit)
  const target = fault.startsWith('ignore') ? join(cwd, '.harness', 'handoff', '.gitignore') : ctx.exclusion
  const original = fs.readFileSync(target, 'utf8')
  if (fault.endsWith('changed')) fs.writeFileSync(target, 'User changes\n')
  else {
    fs.renameSync(target, target + '.kept')
    if (fault.endsWith('replaced')) fs.writeFileSync(target, original, { mode: 0o600 })
  }
  await expect(ctx.create()(ctx.prepared, ctx.permit)).rejects.toThrow()
  if (fault.endsWith('removed')) expect(fs.existsSync(target)).toBe(false)
  else expect(fs.readFileSync(target, 'utf8')).toBe(fault.endsWith('changed') ? 'User changes\n' : original)
})

it('rechecks exclusions changed between the last document link and commit', async () => {
  const ctx = await setup(true), link = fs.linkSync
  vi.spyOn(fs, 'linkSync').mockImplementation((from, to) => {
    link(from, to)
    if (to === join(cwd, ctx.prepared.result.file!)) fs.writeFileSync(ctx.exclusion, 'User changes\n')
  })
  await expect(ctx.publish(ctx.prepared, ctx.permit)).rejects.toThrow()
  const receipt = fs.readdirSync(join(data, 'handoff-receipts')).find(name => name.endsWith('.json'))!
  expect(JSON.parse(fs.readFileSync(join(data, 'handoff-receipts', receipt), 'utf8')).committed).toBe(false)
  expect(fs.readFileSync(ctx.exclusion, 'utf8')).toBe('User changes\n')
})

it.each(['preparation', 'request', 'session', 'project', 'route', 'alias', 'git', 'git file', 'result', 'documents', 'exclude'])
('rejects unbounded unknown %s fields before filesystem effects', async where => {
  const ctx = await setup(true), p = ctx.prepared as unknown as Record<string, any>
  const targets: Record<string, Record<string, unknown>> = { preparation: p, request: p.request, session: p.sessions[0],
    project: p.project, route: p.project.route[0], git: p.git, result: p.result, documents: p.documents, exclude: p.exclude }
  if (where === 'alias') { p.project.route[0].alias = { target: '/fixture', version: '1' }; targets.alias = p.project.route[0].alias }
  if (where === 'git file') { p.git.files = [{ path: '/fixture', version: '1' }]; targets['git file'] = p.git.files[0] }
  targets[where].extra = 'x'.repeat(1024 * 1024)
  await expect(ctx.publish(ctx.prepared, ctx.permit)).rejects.toThrow()
  expect(fs.readdirSync(data)).toEqual([]); expect(fs.existsSync(join(cwd, '.harness'))).toBe(false)
})

it.each(['request', 'source', 'receipt', 'project'].flatMap(fault => Array.from({ length: 7 }, (_, index) => [fault, index + 1] as const))
  .concat([3, 4, 5, 6, 7].map(stage => ['ignore', stage] as const), [4, 5, 6, 7].map(stage => ['exclude', stage] as const)))
('holds a changed %s at publication checkpoint %s before another public write', async (fault, stage) => {
  const ctx = await setup(true), yieldLoop = timers.setImmediate, link = fs.linkSync, rename = fs.renameSync
  let count = 0, revoked = false, current = true, writes = 0
  ctx.permit.current = () => current
  const publicPath = (path: fs.PathLike) => String(path) === ctx.exclusion || String(path) === join(cwd, '.harness', 'handoff', '.gitignore')
    || String(path).endsWith('.md')
  vi.spyOn(fs, 'linkSync').mockImplementation((from, to) => { if (revoked && publicPath(to)) writes++; link(from, to) })
  vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => { if (revoked && publicPath(to)) writes++; rename(from, to) })
  vi.spyOn(timers, 'setImmediate').mockImplementation(async () => {
    await yieldLoop()
    if (++count !== stage) return
    if (fault === 'request') current = false
    if (fault === 'source') ctx.rows.set(row.agentId, { ...row, boundAt: 2 })
    if (fault === 'receipt') {
      const name = fs.readdirSync(join(data, 'handoff-receipts')).find(name => name.endsWith('.json'))!
      fs.writeFileSync(join(data, 'handoff-receipts', name), '{}')
    }
    if (fault === 'project') { rename(cwd, cwd + '.original'); fs.mkdirSync(cwd) }
    if (fault === 'ignore') fs.writeFileSync(join(cwd, '.harness', 'handoff', '.gitignore'), 'User changes\n')
    if (fault === 'exclude') fs.writeFileSync(ctx.exclusion, 'User changes\n')
    revoked = true
  })
  await expect(ctx.publish(ctx.prepared, ctx.permit)).rejects.toThrow()
  expect(revoked).toBe(true); expect(writes).toBe(0)
  if (fault === 'request' || fault === 'source') {
    current = true; ctx.rows.set(row.agentId, row); revoked = false
    expect(await ctx.create()(ctx.prepared, ctx.permit)).toEqual(ctx.prepared.result)
  }
})

it.each(['ignore guard', 'exclusion guard', 'final confirmation'])('holds a request that expires during the %s', async fault => {
  const ctx = await setup(true), open = fs.openSync, link = fs.linkSync, rename = fs.renameSync
  const yieldLoop = timers.setImmediate, document = join(cwd, ctx.prepared.result.file!)
  let clock = 0, fired = false, checkpoint = 0, lateWrites = 0, guarded = 0
  vi.spyOn(performance, 'now').mockImplementation(() => clock)
  ctx.permit.current = () => clock < 1_000
  vi.spyOn(timers, 'setImmediate').mockImplementation(async () => { await yieldLoop(); checkpoint++ })
  const staged = (folder: string) => fs.readdirSync(folder).filter(name => name.endsWith('.stage')).length
  const folder = dirname(document)
  // A guard reads what it guards, then confirms it is durable: the request runs out as it opens the file to confirm (its
  // second open), whether or not that file still needs a flush. Its 1 s permit runs out well inside the 3 s the native
  // evidence it is reading has, as a request does: the hold is the request's. The ignore guard is the one in the
  // exclusion step (its stage is there); the exclusion guard the one just before the first document goes in (its stage
  // is there beside the ignore's); the final confirmation the last pass.
  vi.spyOn(fs, 'openSync').mockImplementation((...args) => {
    const path = String(args[0])
    if (!fired && (fault === 'ignore guard' && basename(path) === '.gitignore' && staged(dirname(ctx.exclusion)) === 1
      || fault === 'exclusion guard' && path === ctx.exclusion && fs.existsSync(folder) && staged(folder) === 2
      || fault === 'final confirmation' && path === document && checkpoint === 7) && ++guarded === 2) {
      fired = true; clock = 1_001
    }
    return open(...args)
  })
  const visible = (path: fs.PathLike) => String(path) === ctx.exclusion || String(path).endsWith('.md') || basename(String(path)) === '.gitignore'
  vi.spyOn(fs, 'linkSync').mockImplementation((from, to) => { if (clock && visible(to)) lateWrites++; link(from, to) })
  vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => { if (clock && visible(to)) lateWrites++; rename(from, to) })
  await expect(ctx.publish(ctx.prepared, ctx.permit)).rejects.toMatchObject({ code: 'HANDOFF_UNAVAILABLE' })
  expect(fired).toBe(true); expect(lateWrites).toBe(0)
  clock = 0
  expect(await ctx.create()(ctx.prepared, ctx.permit)).toEqual(ctx.prepared.result)
})

it('holds a request that expires while its receipt flushes, before the receipt goes in', async () => {
  const ctx = await setup(), open = fs.openSync, flush = fs.fsync
  const paths = new Map<number, string>()
  let clock = 0, fired = false
  vi.spyOn(performance, 'now').mockImplementation(() => clock)
  ctx.permit.current = () => clock < 1_000
  vi.spyOn(fs, 'openSync').mockImplementation((...args) => { const fd = open(...args); paths.set(fd, String(args[0])); return fd })
  vi.spyOn(fs, 'fsync').mockImplementation((fd, done) => flush(fd, error => {
    if (!fired && paths.get(fd)!.endsWith('.tmp')) { fired = true; clock = 1_001 }
    done(error)
  }))
  await expect(ctx.publish(ctx.prepared, ctx.permit)).rejects.toMatchObject({ code: 'HANDOFF_UNAVAILABLE' })
  expect(fired).toBe(true)
  expect(fs.readdirSync(join(data, 'handoff-receipts')).filter(name => name.endsWith('.json'))).toEqual([])
  expect(fs.existsSync(join(cwd, '.harness'))).toBe(false)
  clock = 0
  expect(await ctx.create()(ctx.prepared, ctx.permit)).toEqual(ctx.prepared.result)
})

async function peer(ctx: Awaited<ReturnType<typeof setup>>, sameProject: boolean) {
  const { handoffSessionFact } = await import('../lib/handoffAuthority.js')
  const { NativeFiles } = await import('../engines/kit/nativeFiles.js')
  const { nativeFileKey } = await import('../engines/kit/nativePaths.js')
  const { handoffGitRoute } = await import('../lib/handoffGit.js')
  const otherCwd = sameProject ? cwd : join(cwd, 'subproject')
  if (!sameProject) fs.mkdirSync(otherCwd)
  const other = { ...row, agentId: 'peer', cwd: otherCwd }
  ctx.rows.set(other.agentId, other)
  const files = new NativeFiles(), project = files.locate(otherCwd)!
  return { ...structuredClone(ctx.prepared), request: { ...ctx.prepared.request, agentId: other.agentId }, sessions: [handoffSessionFact(other)],
    project: { cwd: otherCwd, path: project.path, fileKey: nativeFileKey(project.info), route: files.paths.snapshot() }, git: handoffGitRoute(otherCwd),
    result: { ...ctx.prepared.result, cwd: otherCwd, file: `.harness/handoff/peer-${CHANGE}.md` } }
}
async function refreshExclude(prepared: PreparedHandoff) {
  const { readHandoffFile } = await import('../lib/handoffFiles.js')
  const { handoffExcludeText } = await import('../lib/handoffAuthority.js')
  const current = readHandoffFile(prepared.exclude!.path, 128 * 1024)
  return { ...prepared, exclude: { path: current.path, before: current.text, after: handoffExcludeText(current.text), version: current.version, route: current.route } }
}

it.each([true, false])('serializes publication and refreshes a stale shared exclusion (same project: %s)', async sameProject => {
  const ctx = await setup(true), second = await peer(ctx, sameProject)
  const pending = ctx.publish(ctx.prepared, ctx.permit)
  await expect(ctx.publish(second, ctx.permit)).rejects.toMatchObject({ code: 'BUSY' })
  expect(await pending).toEqual(ctx.prepared.result)
  await expect(ctx.publish(second, ctx.permit)).rejects.toThrow()
  expect(fs.readdirSync(join(data, 'handoff-receipts')).filter(name => name.endsWith('.json'))).toHaveLength(1)
  expect(await ctx.publish(await refreshExclude(second), ctx.permit)).toEqual(second.result)
})

it('finishes its retained snapshot after interruption and a peer completes the shared exclusion', async () => {
  const ctx = await setup(true), second = await peer(ctx, false), yieldLoop = timers.setImmediate
  vi.spyOn(timers, 'setImmediate').mockRejectedValueOnce(Error('lost request after reservation')).mockImplementation(yieldLoop)
  await expect(ctx.publish(ctx.prepared, ctx.permit)).rejects.toThrow()
  expect(await ctx.publish(second, ctx.permit)).toEqual(second.result)
  const fresh = await refreshExclude(ctx.prepared)
  fresh.documents!.markdown = 'A later preparation must not replace the reserved snapshot'
  await expect(ctx.create()(fresh, ctx.permit)).resolves.toEqual(ctx.prepared.result)
  expect(fs.readFileSync(join(cwd, fresh.result.file!), 'utf8')).toBe('The reviewed handoff\n')
})

it.each(['exclusion reservation', 'exclusion rename'])('recovers after %s and a peer publishes through the shared exclusion', async fault => {
  const ctx = await setup(true), second = await peer(ctx, false), rename = fs.renameSync
  let fired = false
  vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
    rename(from, to)
    if (!fired && (fault === 'exclusion rename' ? String(to) === ctx.exclusion
      : String(to).includes('handoff-receipts') && JSON.parse(fs.readFileSync(to, 'utf8')).exclude !== null)) {
      fired = true; throw Error('Interrupted after exclusion progress')
    }
  })
  await expect(ctx.publish(ctx.prepared, ctx.permit)).rejects.toThrow()
  expect(fired).toBe(true)
  fs.appendFileSync(ctx.exclusion, '# A user addition must survive\n')
  expect(await ctx.publish(await refreshExclude(second), ctx.permit)).toEqual(second.result)
  const preserved = fs.readFileSync(ctx.exclusion, 'utf8'), fresh = await refreshExclude(ctx.prepared)
  fresh.documents!.markdown = 'Later history must not replace the original snapshot'
  await expect(ctx.create()(fresh, ctx.permit)).resolves.toEqual(ctx.prepared.result)
  expect(fs.readFileSync(ctx.exclusion, 'utf8')).toBe(preserved)
  expect(fs.readFileSync(join(cwd, fresh.result.file!), 'utf8')).toBe('The reviewed handoff\n')
})

it.each(['project key', 'project path', 'missing project route', 'Git metadata', 'Git flag', 'missing exclusion', 'exclusion path', 'exclusion contents'])
('rejects an altered %s before reserving the intent', async field => {
  const ctx = await setup(true), p = ctx.prepared
  if (field === 'project key') p.project.fileKey = '1:2'
  if (field === 'project path') p.project.path = data
  if (field === 'missing project route') p.project.route = p.project.route.slice(1)
  if (field === 'Git metadata') p.git.route = p.git.route.slice(1)
  if (field === 'Git flag') p.result.gitRepo = false
  if (field === 'missing exclusion') p.exclude = null
  if (field === 'exclusion path') p.exclude!.path = join(cwd, 'other-exclude')
  if (field === 'exclusion contents') p.exclude!.after = 'Discard the original file'
  await expect(ctx.publish(p, ctx.permit)).rejects.toMatchObject({ code: 'IDENTITY_UNAVAILABLE' })
  expect(fs.readdirSync(data)).toEqual([])
})

it('bounds discovery and by-ID selection witnesses without evicting a fresh selection', async () => {
  const ctx = await setup(), { createHandoffPublisher } = await import('./handoffPublication.js')
  let now = 0
  const publish = createHandoffPublisher({ ...ctx.deps, now: () => now })
  for (let index = 0; index < 128; index++) {
    publish.observed({ ...row, agentId: `agent-${index}` }, null)
    publish.selected('codex', `session-${index}`, undefined, '/fixture')
  }
  expect(() => publish.observed({ ...row, agentId: 'extra' }, null)).toThrow()
  expect(() => publish.selected('codex', 'extra', undefined, null)).toThrow()
  publish.observed({ ...row, agentId: 'agent-0' }, null)
  publish.selected('codex', 'session-0', undefined, '/fixture')
  now = 5_001
  publish.observed({ ...row, agentId: 'extra' }, null)
  publish.selected('codex', 'extra', '/profile', null)
  row.sessionId = ''
  const { handoffSessionFact } = await import('../lib/handoffAuthority.js')
  ctx.prepared.sessions = [handoffSessionFact(row)]
  ctx.prepared.documents = null; ctx.prepared.result.file = null
  publish.observed(row, null)
  now += 5_001
  await expect(publish(ctx.prepared, ctx.permit)).rejects.toMatchObject({ code: 'IDENTITY_UNAVAILABLE' })
  // Kept for the request's deadline: one a test on a loaded machine raises keeps them as long.
  const patient = createHandoffPublisher({ ...ctx.deps, now: () => now, deadlineMs: 60_000 })
  patient.observed(row, null)
  now += 60_001
  await expect(patient(ctx.prepared, ctx.permit)).rejects.toMatchObject({ code: 'IDENTITY_UNAVAILABLE' })
  patient.observed(row, null)
  now += 60_000
  expect(await patient(ctx.prepared, ctx.permit)).toEqual(ctx.prepared.result)
  // As shipped, a fresh observation after an expired one is honored again.
  publish.observed(row, null)
  expect(await publish(ctx.prepared, ctx.permit)).toEqual(ctx.prepared.result)
})

it('holds an unserializable inline preparation without filesystem effects', async () => {
  const ctx = await setup()
  await expect(ctx.publish(new Proxy(ctx.prepared, {}), ctx.permit)).rejects.toMatchObject({ code: 'IDENTITY_UNAVAILABLE' })
  expect(fs.readdirSync(data)).toEqual([])
})

// OpenCode's history comes from its database, so no file it was read from is named here.
it('publishes a bound fork\'s own conversation, read from no file', async () => {
  row.forkedFrom = { agentId: 'source', name: 'Source', sessionId: 'ses-source' }
  const ctx = await setup()
  await expect(ctx.publish(ctx.prepared, ctx.permit)).resolves.toEqual(ctx.prepared.result)
})

it('rechecks request lifetime after reading current authority', async () => {
  const ctx = await setup()
  let current = true
  ctx.permit.current = () => current
  ctx.deps.resolve = id => { current = false; return ctx.rows.get(id) }
  await expect(ctx.publish(ctx.prepared, ctx.permit)).rejects.toMatchObject({ code: 'HANDOFF_UNAVAILABLE' })
  expect(fs.readdirSync(data)).toEqual([])
})

it('on Windows, publishes a second change in the project and retries the first, as no file is flushed read-only', async () => {
  // Windows flushes only a handle open for writing: an fsync through a read-only one is EPERM (measured on Windows 11,
  // #4919), a directory's included (lib/windows/directorySync.spec.ts). The first publication flushed only files it
  // wrote; a second one meets the .gitignore and exclusion line the first left, and a retry the files it published.
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
  const open = fs.openSync, flush = fs.fsync, readOnly = new Set<number>()
  vi.spyOn(fs, 'openSync').mockImplementation((...args: Parameters<typeof fs.openSync>) => {
    const fd = open(...args), flags = args[1]
    if (typeof flags === 'number' ? (flags & 3) === fs.constants.O_RDONLY : flags === undefined || flags === 'r') readOnly.add(fd)
    else readOnly.delete(fd)
    return fd
  })
  vi.spyOn(fs, 'fsync').mockImplementation((fd, done) => readOnly.has(fd)
    ? queueMicrotask(() => done(Object.assign(new Error('EPERM: operation not permitted, fsync'), { code: 'EPERM' })))
    : flush(fd, done))
  Object.defineProperty(process, 'platform', { ...platform, value: 'win32' })
  try {
    const ctx = await setup(true), change = '2'.repeat(32)
    expect(await ctx.publish(ctx.prepared, ctx.permit)).toEqual(ctx.prepared.result)
    const second = await refreshExclude({ ...structuredClone(ctx.prepared), request: { ...ctx.prepared.request, changeId: change },
      result: { ...ctx.prepared.result, file: `.harness/handoff/selected-${change}.md` } })
    expect(await ctx.publish(second, ctx.permit)).toEqual(second.result)
    expect(await ctx.create()(ctx.prepared, ctx.permit)).toEqual(ctx.prepared.result)
    expect(fs.readFileSync(join(cwd, second.result.file!), 'utf8')).toBe(second.documents!.markdown)
  } finally {
    Object.defineProperty(process, 'platform', platform)
  }
})

it('a project keeps only its handoffs and one .gitignore after 1, 3 and 10 handoffs, and each receipt one file (#4959)', async () => {
  const ctx = await setup(), folder = join(cwd, '.harness', 'handoff'), receipts = join(data, 'handoff-receipts')
  const counts: object[] = []
  for (let handoffs = 1; handoffs <= 10; handoffs++) {
    const next = anotherChange(ctx.prepared, handoffs.toString(16).padStart(32, '0'))
    await expect(ctx.publish(next, ctx.permit)).resolves.toEqual(next.result)
    if (![1, 3, 10].includes(handoffs)) continue
    const names = fs.readdirSync(receipts)
    counts.push({ handoffs, entries: fs.readdirSync(folder).length, stages: stagesLeft().length,
      receipts: names.filter(name => name.endsWith('.json')).length, temporaries: names.filter(name => name.endsWith('.tmp')).length })
  }
  // Each handoff leaves its document and its transcript; the project one .gitignore.
  expect(counts).toEqual([
    { handoffs: 1, entries: 3, stages: 0, receipts: 1, temporaries: 0 },
    { handoffs: 3, entries: 7, stages: 0, receipts: 3, temporaries: 0 },
    { handoffs: 10, entries: 21, stages: 0, receipts: 10, temporaries: 0 },
  ])
})

it("leaves another handoff's stages: one stopped after a link links its document again from its stage once that is gone (#4959)", async () => {
  const ctx = await setup(), link = fs.linkSync, transcript = join(cwd, ctx.prepared.result.file!.replace(/\.md$/, '.transcript.md'))
  let fired = false
  vi.spyOn(fs, 'linkSync').mockImplementation((from, to) => {
    link(from, to)
    if (!fired && String(to) === transcript) { fired = true; throw Object.assign(new Error('injected publication interruption'), { code: 'EIO' }) }
  })
  // Stopped after its transcript's link, before its commit: its receipt records the stage, which now has two names.
  await expect(ctx.publish(ctx.prepared, ctx.permit)).rejects.toThrow()
  expect(fired).toBe(true)
  // Another change in the project is published meanwhile; then a person removes the stopped handoff's transcript.
  const next = anotherChange(ctx.prepared, '2'.repeat(32))
  await expect(ctx.publish(next, ctx.permit)).resolves.toEqual(next.result)
  fs.unlinkSync(transcript)
  await expect(ctx.publish(ctx.prepared, ctx.permit)).resolves.toEqual(ctx.prepared.result)
  expect(fs.readFileSync(transcript, 'utf8')).toBe(ctx.prepared.documents!.transcript)
  expect(stagesLeft()).toEqual([])
})

it("removes its own stages' names, and no other handoff's, no file with one name, no folder, no other name (#4959)", async () => {
  const ctx = await setup(), folder = join(cwd, '.harness', 'handoff')
  const { handoffHash } = await import('../lib/handoffAuthority.js')
  const id = handoffHash(JSON.stringify([ctx.prepared.request.agentId, ctx.prepared.request.changeId]))
  // An earlier attempt's stage of this handoff with another name, as a crash after its .gitignore's link leaves one.
  const own = stageName(id), other = stageName('a'.repeat(64)), alone = stageName(id), directory = stageName(id)
  const document = earlierHandoff([own, other, 'notes.stage'])
  fs.writeFileSync(join(folder, alone), 'A stage with one name\n', { mode: 0o600 })
  fs.mkdirSync(join(folder, directory), { mode: 0o700 })
  await expect(ctx.publish(ctx.prepared, ctx.permit)).resolves.toEqual(ctx.prepared.result)
  expect(stagesLeft()).toEqual([other, alone, directory, 'notes.stage'].sort())
  expect(fs.readFileSync(document, 'utf8')).toBe('An earlier handoff\n')
  expect(fs.statSync(document).nlink).toBe(3)
  expect(fs.readFileSync(join(folder, alone), 'utf8')).toBe('A stage with one name\n')
})

it.each(['unlink', 'lstat', 'listing'])('a stage sweep whose %s fails leaves the handoff published; its retry sweeps what it left (#4959)', async step => {
  const ctx = await setup(), folder = join(cwd, '.harness', 'handoff')
  const unlink = fs.unlinkSync, lstat = fs.lstatSync, list = fs.readdirSync, rename = fs.renameSync
  let committed = false, failed: string | undefined
  const refuse = (path: fs.PathLike, code: string): never => {
    failed = String(path)
    throw Object.assign(new Error(`${code}: refused, ${step}`), { code })
  }
  vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
    if (String(to).includes('handoff-receipts') && JSON.parse(fs.readFileSync(from, 'utf8')).committed) committed = true
    rename(from, to)
  })
  // Windows refuses to remove a name another process holds open (EBUSY, EPERM), and to read one it may not (EACCES).
  vi.spyOn(fs, 'unlinkSync').mockImplementation(path => {
    if (step === 'unlink' && !failed && String(path).endsWith('.stage')) refuse(path, 'EBUSY')
    unlink(path)
  })
  vi.spyOn(fs, 'lstatSync').mockImplementation(((path: fs.PathLike, options?: undefined) => {
    if (step === 'lstat' && committed && !failed && String(path).endsWith('.stage')) refuse(path, 'EPERM')
    return lstat(path, options)
  }) as typeof fs.lstatSync)
  vi.spyOn(fs, 'readdirSync').mockImplementation(((path: fs.PathLike, options?: undefined) => {
    if (step === 'listing' && !failed && String(path) === folder) refuse(path, 'EACCES')
    return list(path, options)
  }) as typeof fs.readdirSync)
  await expect(ctx.publish(ctx.prepared, ctx.permit)).resolves.toEqual(ctx.prepared.result)
  expect(failed).toBeDefined()
  expect(committed).toBe(true)
  expect(stagesLeft()).toHaveLength(step === 'listing' ? 3 : 1)
  await expect(ctx.publish(ctx.prepared, ctx.permit)).resolves.toEqual(ctx.prepared.result)
  expect(stagesLeft()).toEqual([])
})
