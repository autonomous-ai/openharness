import { clearEngineHomeFixture } from '../testing/engineHomeFixture.js'
import { nativeConversationFixture } from '../testing/nativeConversationEvidence.js'
import { darwinProcessImages } from '../testing/darwinProcessImages.js'
import { SYSTEM_FOLDERS } from '../testing/testPath.js'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'fs'
import { execFileSync, spawn } from 'child_process'
import { tmpdir } from 'os'
import { delimiter, join } from 'path'
import { continuationOf } from '../engines/sessionFiles.js'

const claudeContinuation = (path: string) => continuationOf('claude', path)

/**
 * Repair binds a live launcher back to a session the daemon lost track of. The danger is not failing to
 * find one — that only costs a tile until the next turn — it is finding the WRONG one and pointing an
 * agent at another agent's transcript. So these tests are mostly about when it must refuse.
 */

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  delete process.env.GROK_HOME
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.resetModules()
})

function tempRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), 'repair-'))
  dirs.push(dir)
  return dir
}

/** A claude-shaped transcript: `<id>.jsonl` under a project dir, first line carrying its cwd. */
function writeTranscript(root: string, project: string, id: string, cwd: string, mtimeMs: number): void {
  const dir = join(root, project)
  mkdirSync(dir, { recursive: true })
  const file = join(dir, `${id}.jsonl`)
  writeFileSync(file, `${JSON.stringify({ type: 'session', cwd, id })}\n`)
  utimesSync(file, new Date(mtimeMs), new Date(mtimeMs))
}

async function load(claudeProjectsDir: string) {
  vi.resetModules()
  process.env.CLAUDE_PROJECTS_DIR = claudeProjectsDir
  return import('./sessionRepair.js')
}

const STARTED_AT = Date.parse('2026-08-03T09:00:00Z')
const CWD = '/Users/demo/work/project'
const hasSqlite = (() => {
  try { execFileSync('sqlite3', ['-version'], { stdio: 'ignore' }); return true } catch { return false }
})()

describe('session repair', () => {
  it('excludes a known fork parent before deciding whether a recent-file pool is unique', async () => {
    const root = tempRoot()
    writeTranscript(root, 'proj', 'parent', CWD, STARTED_AT + 5_000)
    const { findLiveSession } = await load(root)
    await expect(findLiveSession('claude', CWD, STARTED_AT, { bornOnly: true, excludedSessionId: 'parent' })).resolves.toBeNull()
    writeTranscript(root, 'proj', 'child', CWD, STARTED_AT + 6_000)
    await expect(findLiveSession('claude', CWD, STARTED_AT, { bornOnly: true, excludedSessionId: 'parent' }))
      .resolves.toMatchObject({ sessionId: 'child' })
  })

  it('finds the session the running engine started in this directory', async () => {
    const root = tempRoot()
    writeTranscript(root, 'proj', 'sess-live', CWD, STARTED_AT + 5_000)
    const { findLiveSession } = await load(root)

    await expect(findLiveSession('claude', CWD, STARTED_AT))
      .resolves.toMatchObject({ sessionId: 'sess-live' })
  })

  it('finds the cwd even when the transcript opens with bookkeeping lines', async () => {
    // Claude's first records are `leafUuid` / `mode` with no cwd anywhere in them. A first-line-only read
    // therefore matched NO claude session on a real machine — the repair returned null for a pane whose
    // transcript was sitting right there.
    const root = tempRoot()
    const dir = join(root, 'proj')
    mkdirSync(dir, { recursive: true })
    const file = join(dir, 'sess-meta-first.jsonl')
    writeFileSync(file, [
      JSON.stringify({ type: 'summary', leafUuid: 'x', sessionId: 'sess-meta-first' }),
      JSON.stringify({ type: 'x-mode', mode: 'default', sessionId: 'sess-meta-first' }),
      JSON.stringify({ type: 'user', cwd: CWD, sessionId: 'sess-meta-first' }),
      '',
    ].join('\n'))
    utimesSync(file, new Date(STARTED_AT + 5_000), new Date(STARTED_AT + 5_000))
    const { findLiveSession } = await load(root)

    await expect(findLiveSession('claude', CWD, STARTED_AT))
      .resolves.toMatchObject({ sessionId: 'sess-meta-first' })
  })

  it('ignores a session that predates the process now running the pane', async () => {
    // A transcript older than the engine cannot be what it is running — that would be a resume, and
    // resumes name their id on the command line (discoverTmuxResumes handles those).
    const root = tempRoot()
    writeTranscript(root, 'proj', 'sess-yesterday', CWD, STARTED_AT - 24 * 3_600_000)
    const { findLiveSession } = await load(root)

    await expect(findLiveSession('claude', CWD, STARTED_AT)).resolves.toBeNull()
  })

  it('ignores a session belonging to a different directory', async () => {
    const root = tempRoot()
    writeTranscript(root, 'other', 'sess-elsewhere', '/Users/demo/other', STARTED_AT + 5_000)
    const { findLiveSession } = await load(root)

    await expect(findLiveSession('claude', CWD, STARTED_AT)).resolves.toBeNull()
  })

  it('does not hand a just-exited session to the engine that replaced it', async () => {
    // Real sequence: `/exit`, then relaunch in the same pane seconds later. The dead transcript's last
    // write is still fresh, so a mtime-only rule with a generous slack bound the NEW agent to the OLD
    // session id (measured on a live pane). Its file was created before this process and has not been
    // written to since it started — neither tier may accept it.
    const root = tempRoot()
    const dir = join(root, 'proj')
    mkdirSync(dir, { recursive: true })
    const file = join(dir, 'sess-just-exited.jsonl')
    writeFileSync(file, `${JSON.stringify({ type: 'user', cwd: CWD })}\n`)
    const born = Date.now()                    // the temp file's real birthtime
    const lastWrite = born + 20_000            // it wrote, then the user exited…
    utimesSync(file, new Date(lastWrite), new Date(lastWrite))
    const { findLiveSession } = await load(root)

    // …and the replacement process started AFTER that last write.
    await expect(findLiveSession('claude', CWD, born + 40_000)).resolves.toBeNull()
  })

  it('still finds a RESUMED session, whose file is old but freshly written', async () => {
    // The other side of the same coin: `claude --resume` writes to a transcript created earlier. A write
    // that lands after the process started is what marks it as the one being run right now.
    const root = tempRoot()
    const dir = join(root, 'proj')
    mkdirSync(dir, { recursive: true })
    const file = join(dir, 'sess-resumed.jsonl')
    writeFileSync(file, `${JSON.stringify({ type: 'user', cwd: CWD })}\n`)
    const born = Date.now()
    const startedAt = born + 30_000            // the engine started well after the file was created…
    utimesSync(file, new Date(startedAt + 10_000), new Date(startedAt + 10_000)) // …and wrote after that
    const { findLiveSession } = await load(root)

    await expect(findLiveSession('claude', CWD, startedAt))
      .resolves.toMatchObject({ sessionId: 'sess-resumed' })
  })

  it('refuses to choose when two agents are running in the same directory', async () => {
    // The whole point: a wrong guess wires one agent's tile to the other's transcript, and nothing
    // downstream could tell. Staying invisible for one more turn is the cheaper failure.
    const root = tempRoot()
    writeTranscript(root, 'proj', 'sess-a', CWD, STARTED_AT + 5_000)
    writeTranscript(root, 'proj', 'sess-b', CWD, STARTED_AT + 9_000)
    const { findLiveSession } = await load(root)

    await expect(findLiveSession('claude', CWD, STARTED_AT)).resolves.toBeNull()
  })

  it('picks the transcript path along with the id, so the session can actually be tailed', async () => {
    const root = tempRoot()
    writeTranscript(root, 'proj', 'sess-live', CWD, STARTED_AT + 1_000)
    const { findLiveSession } = await load(root)

    const found = await findLiveSession('claude', CWD, STARTED_AT)
    expect(found?.transcriptPath).toBe(join(root, 'proj', 'sess-live.jsonl'))
  })

  it('skips sidecar files that are not transcripts', async () => {
    // Command Code writes `<id>.checkpoints.jsonl` next to the real transcript; adopting one would
    // register a session id that no reader can follow.
    const root = tempRoot()
    const dir = join(root, 'proj')
    mkdirSync(dir, { recursive: true })
    const sidecar = join(dir, 'sess-live.checkpoints.jsonl')
    writeFileSync(sidecar, `${JSON.stringify({ cwd: CWD })}\n`)
    utimesSync(sidecar, new Date(STARTED_AT + 5_000), new Date(STARTED_AT + 5_000))
    const { findLiveSession } = await load(root)

    await expect(findLiveSession('claude', CWD, STARTED_AT)).resolves.toBeNull()
  })

  it('says nothing rather than throwing when the engine store is missing', async () => {
    const { findLiveSession } = await load(join(tempRoot(), 'does-not-exist'))
    await expect(findLiveSession('claude', CWD, STARTED_AT)).resolves.toBeNull()
  })

  it('has no answer for cursor, and says so instead of guessing', async () => {
    // Cursor transcripts are located by id, not listed by directory; its resumes have their own path.
    const { findLiveSession } = await load(tempRoot())
    await expect(findLiveSession('cursor', CWD, STARTED_AT)).resolves.toBeNull()
  })
})

/**
 * A fork is bound by the repair sweep (`bornOnly`) while its parent is usually still running. The parent's
 * Claude subagents write transcripts of their own right next to it, and being the youngest file in the
 * project they used to be picked as the fork's session — wiring the fork to a subagent of its parent.
 */
describe('session repair — Claude subagent transcripts', () => {
  const lines = (...records: object[]) => `${records.map(r => JSON.stringify(r)).join('\n')}\n`
  function write(root: string, rel: string, body: string, mtimeMs: number): string {
    const file = join(root, rel)
    mkdirSync(join(file, '..'), { recursive: true })
    writeFileSync(file, body)
    utimesSync(file, new Date(mtimeMs), new Date(mtimeMs))
    return file
  }
  function projects(): string { return join(tempRoot(), 'projects') }
  async function sweep(root: string) {
    const { findLiveSession } = await load(root)
    return findLiveSession('claude', CWD, STARTED_AT, { bornOnly: true, pid: 4242 })
  }
  function parentWithSubagent(root: string): void {
    write(root, 'proj/p-sess.jsonl', lines({ type: 'user', isSidechain: false, cwd: CWD }), STARTED_AT - 3_600_000)
    write(root, 'proj/p-sess/subagents/agent-a1.jsonl',
      lines({ type: 'user', isSidechain: true, cwd: CWD, sessionId: 'p-sess' }), STARTED_AT + 60_000)
  }

  it('S1 never binds a subagent transcript, even when it is the only candidate', async () => {
    const root = projects()
    parentWithSubagent(root)
    await expect(sweep(root)).resolves.toBeNull()
  })

  it('S2 binds the fork own transcript instead of the parent subagent', async () => {
    const root = projects()
    parentWithSubagent(root)
    const file = write(root, 'proj/fork-sess.jsonl',
      lines({ type: 'permission-mode' }, { type: 'user', isSidechain: false, cwd: CWD }), STARTED_AT + 30_000)
    await expect(sweep(root)).resolves.toEqual({ sessionId: 'fork-sess', transcriptPath: file })
  })

  it('S3 skips a sidechain transcript even outside a subagents directory', async () => {
    const root = projects()
    write(root, 'proj/agent-b2.jsonl', lines({ type: 'user', isSidechain: true, cwd: CWD }), STARTED_AT + 10_000)
    await expect(sweep(root)).resolves.toBeNull()
  })

  it('S4 reads the first isSidechain flag past bookkeeping records and ignores later ones', async () => {
    const root = projects()
    const file = write(root, 'proj/main-sess.jsonl', lines(
      { type: 'summary' }, { type: 'x-mode' },
      { type: 'user', isSidechain: false, cwd: CWD },
      { type: 'assistant', isSidechain: true },
    ), STARTED_AT + 10_000)
    await expect(sweep(root)).resolves.toEqual({ sessionId: 'main-sess', transcriptPath: file })
  })

  it('does not refuse every transcript because the projects root sits under a folder named subagents', async () => {
    const root = join(tempRoot(), 'subagents', 'projects')
    const file = write(root, 'proj/main-sess.jsonl', lines({ type: 'user', isSidechain: false, cwd: CWD }), STARTED_AT + 10_000)
    await expect(sweep(root)).resolves.toEqual({ sessionId: 'main-sess', transcriptPath: file })
  })

  it('still refuses a subagents directory below such a root', async () => {
    const root = join(tempRoot(), 'subagents', 'projects')
    write(root, 'proj/p/subagents/agent-a1.jsonl', lines({ type: 'user', cwd: CWD }), STARTED_AT + 10_000)
    await expect(sweep(root)).resolves.toBeNull()
  })

  it('reads only the head of a large transcript', async () => {
    const root = projects()
    const filler = JSON.stringify({ type: 'assistant', text: 'x'.repeat(300 * 1024) })
    // The opening record fits the head; a huge record after it must not be needed.
    const file = write(root, 'proj/big-sess.jsonl',
      `${JSON.stringify({ type: 'user', isSidechain: false, cwd: CWD })}\n${filler}\n`, STARTED_AT + 10_000)
    await expect(sweep(root)).resolves.toEqual({ sessionId: 'big-sess', transcriptPath: file })
  })

  it('treats a transcript with no isSidechain flag as a main session', async () => {
    const root = projects()
    const file = write(root, 'proj/plain-sess.jsonl', lines({ type: 'user', cwd: CWD }), STARTED_AT + 10_000)
    await expect(sweep(root)).resolves.toEqual({ sessionId: 'plain-sess', transcriptPath: file })
  })
})

describe('session repair — Claude subagent transcripts, verifier cases', () => {
  const lines = (...records: object[]) => `${records.map(r => JSON.stringify(r)).join('\n')}\n`
  function write(root: string, rel: string, body: string, mtimeMs: number): string {
    const file = join(root, rel)
    mkdirSync(join(file, '..'), { recursive: true })
    writeFileSync(file, body)
    utimesSync(file, new Date(mtimeMs), new Date(mtimeMs))
    return file
  }
  afterEach(() => { delete process.env.PI_HOME })

  it('does not let a subagent file make a resumed main session ambiguous (wrote tier)', async () => {
    // A `claude --resume` pane: its own file is old but freshly written, and a Task subagent it ran wrote
    // next to it. Before the fix both sat in the `wrote` tier and the pane was never repaired.
    const root = join(tempRoot(), 'projects')
    const born = Date.now()
    const startedAt = born + 30_000
    const main = write(root, 'proj/main-sess.jsonl', lines({ type: 'user', isSidechain: false, cwd: CWD }), startedAt + 10_000)
    write(root, 'proj/main-sess/subagents/agent-a1.jsonl',
      lines({ type: 'user', isSidechain: true, cwd: CWD, sessionId: 'main-sess' }), startedAt + 20_000)
    const { findLiveSession } = await load(root)
    await expect(findLiveSession('claude', CWD, startedAt)).resolves.toEqual({ sessionId: 'main-sess', transcriptPath: main })
  })

  it('binds the fork next to an old-layout sidechain file that used to tie with it', async () => {
    const root = join(tempRoot(), 'projects')
    write(root, 'proj/agent-b2.jsonl', lines({ type: 'user', isSidechain: true, cwd: CWD, sessionId: 'p-sess' }), STARTED_AT + 50_000)
    const fork = write(root, 'proj/fork-sess.jsonl', lines({ type: 'user', isSidechain: false, cwd: CWD }), STARTED_AT + 30_000)
    const { findLiveSession } = await load(root)
    await expect(findLiveSession('claude', CWD, STARTED_AT, { bornOnly: true, pid: 4242 }))
      .resolves.toEqual({ sessionId: 'fork-sess', transcriptPath: fork })
  })

  it('holds when the opening does not settle the sidechain flag before the read limit', async () => {
    const root = join(tempRoot(), 'projects')
    const opening = Array.from({ length: 25 }, (_, i) => ({ type: 'x-mode', i }))
    write(root, 'proj/long-sess.jsonl',
      lines({ type: 'summary' }, { type: 'user', cwd: CWD }, ...opening, { type: 'user', isSidechain: true, cwd: CWD }),
      STARTED_AT + 10_000)
    const { findLiveSession } = await load(root)
    await expect(findLiveSession('claude', CWD, STARTED_AT, { bornOnly: true }))
      .rejects.toThrow('header exceeds the read limit')
  })

  it('takes the cwd from a later record when the flagged opening carries none', async () => {
    const root = join(tempRoot(), 'projects')
    const file = write(root, 'proj/split-sess.jsonl',
      lines({ type: 'user', isSidechain: false }, { type: 'assistant', cwd: CWD }), STARTED_AT + 10_000)
    const { findLiveSession } = await load(root)
    await expect(findLiveSession('claude', CWD, STARTED_AT, { bornOnly: true }))
      .resolves.toEqual({ sessionId: 'split-sess', transcriptPath: file })
  })

  it('refuses a file whose first flagged record is a sidechain even when a later one says main', async () => {
    const root = join(tempRoot(), 'projects')
    write(root, 'proj/agent-c3.jsonl',
      lines({ type: 'user', isSidechain: true }, { type: 'user', isSidechain: false, cwd: CWD }), STARTED_AT + 10_000)
    const { findLiveSession } = await load(root)
    await expect(findLiveSession('claude', CWD, STARTED_AT, { bornOnly: true })).resolves.toBeNull()
  })

  it('still finds a main session behind a large opening record', async () => {
    const root = join(tempRoot(), 'projects')
    const file = write(root, 'proj/big-sess.jsonl',
      lines({ type: 'summary', summary: 'x'.repeat(150_000) }, { type: 'user', isSidechain: false, cwd: CWD }),
      STARTED_AT + 10_000)
    const { findLiveSession } = await load(root)
    await expect(findLiveSession('claude', CWD, STARTED_AT, { bornOnly: true }))
      .resolves.toEqual({ sessionId: 'big-sess', transcriptPath: file })
  })

  it('treats a non-boolean isSidechain as no flag', async () => {
    const root = join(tempRoot(), 'projects')
    const file = write(root, 'proj/odd-sess.jsonl',
      lines({ type: 'user', isSidechain: 'true', cwd: CWD }, { type: 'user', isSidechain: false }), STARTED_AT + 10_000)
    const { findLiveSession } = await load(root)
    await expect(findLiveSession('claude', CWD, STARTED_AT, { bornOnly: true }))
      .resolves.toEqual({ sessionId: 'odd-sess', transcriptPath: file })
  })

  it('leaves pi alone: its scan does not apply the Claude subagent rule', async () => {
    const piHome = tempRoot()
    process.env.PI_HOME = piHome
    const file = write(join(piHome, 'agent', 'sessions'), '--proj--/subagents/2026-08-03_pi-sess.jsonl',
      lines({ type: 'session', isSidechain: true, cwd: CWD }), STARTED_AT + 10_000)
    const { findLiveSession } = await load(join(tempRoot(), 'projects'))
    await expect(findLiveSession('pi', CWD, STARTED_AT, { bornOnly: true }))
      .resolves.toEqual({ sessionId: 'pi-sess', transcriptPath: file })
  })
})

/**
 * Muse opens sessions of its OWN under the user's workspace — memory reminders are the ones seen live.
 * They share the workspace_root, sit at the same depth, and are BORN LATER, so they beat the real session
 * on every signal repair used to look at. Measured on a live machine: the daemon tailed an 11-line
 * reminder session while the conversation ran on in another file, and web and device received nothing.
 */
describe('session repair — muse', () => {
  /** `<MUSE_HOME>/sessions/YYYY/MM/DD/<uuid>/session.jsonl`, with the workspace on line one. */
  function writeMuseSession(
    home: string,
    id: string,
    workspace: string,
    events: ReadonlyArray<{ scope: string; event: Record<string, unknown> }>,
    mtimeMs: number,
  ): void {
    const dir = join(home, 'sessions', '2026', '08', '06', id)
    mkdirSync(dir, { recursive: true })
    const file = join(dir, 'session.jsonl')
    const lines = [JSON.stringify({ payload: { record: { workspace_root: workspace } } })]
    for (const { scope, event } of events) lines.push(JSON.stringify({ payload: { kind: scope, event } }))
    writeFileSync(file, `${lines.join('\n')}\n`)
    utimesSync(file, new Date(mtimeMs), new Date(mtimeMs))
  }

  // `payload.kind` is the discriminator: a RUN is a conversation turn, a TASK is scheduler bookkeeping.
  // Note the run is asserted WITHOUT a prompt — a scheduled run is a real turn nobody typed.
  const runTurn = { scope: 'run', event: { kind: 'started', prompt: 'xin chao' } }
  const scheduledRun = { scope: 'run', event: { kind: 'started', prompt: '' } }
  const taskOnly = [
    { scope: 'task', event: { kind: 'started', task_id: 't-1' } },
    { scope: 'task', event: { kind: 'status', message: 'opening' } },
  ]

  async function loadMuse(museHome: string) {
    vi.resetModules()
    process.env.MUSE_HOME = museHome
    return import('./sessionRepair.js')
  }

  it('ignores a session nobody typed into, and binds the one they did', async () => {
    const home = tempRoot()
    writeMuseSession(home, 'real-session', CWD, [runTurn], STARTED_AT + 5_000)
    writeMuseSession(home, 'reminder-session', CWD, taskOnly, STARTED_AT + 9_000) // younger: used to win
    const { findLiveSession } = await loadMuse(home)

    await expect(findLiveSession('muse', CWD, STARTED_AT))
      .resolves.toMatchObject({ sessionId: 'real-session' })
  })

  it('binds a SCHEDULED run, whose prompt is empty because nobody typed it', async () => {
    // The filter must key on the run lifecycle, not on the presence of a prompt: a scheduled run is a
    // real turn the scheduler triggered. Requiring a prompt would leave those sessions unbindable.
    const home = tempRoot()
    writeMuseSession(home, 'scheduled-session', CWD, [scheduledRun], STARTED_AT + 5_000)
    const { findLiveSession } = await loadMuse(home)

    await expect(findLiveSession('muse', CWD, STARTED_AT))
      .resolves.toMatchObject({ sessionId: 'scheduled-session' })
  })

  it('binds nothing at all when the only candidate has no user turn', async () => {
    const home = tempRoot()
    writeMuseSession(home, 'reminder-session', CWD, taskOnly, STARTED_AT + 5_000)
    const { findLiveSession } = await loadMuse(home)

    await expect(findLiveSession('muse', CWD, STARTED_AT)).resolves.toBeNull()
  })

  it('still refuses when two real sessions share a directory', async () => {
    // The filter narrows the field; it must not resolve a genuine tie. Two sessions someone typed into
    // is the case the "one muse agent per directory" rule prevents upstream — repair stays fail-closed,
    // because guessing here wires one agent's tile to the other's transcript.
    const home = tempRoot()
    writeMuseSession(home, 'session-a', CWD, [runTurn], STARTED_AT + 5_000)
    writeMuseSession(home, 'session-b', CWD, [runTurn], STARTED_AT + 6_000)
    const { findLiveSession } = await loadMuse(home)

    await expect(findLiveSession('muse', CWD, STARTED_AT)).resolves.toBeNull()
  })
})

describe('session repair — Grok', () => {
  it('derives cwd and session id from the encoded updates.jsonl layout', async () => {
    const home = tempRoot()
    const id = '8184b11d-175e-46cb-9cee-cf41cafe70d2'
    const file = join(home, 'sessions', encodeURIComponent(CWD), id, 'updates.jsonl')
    mkdirSync(join(file, '..'), { recursive: true })
    writeFileSync(file, '{}\n')
    vi.resetModules()
    process.env.GROK_HOME = home
    const { findLiveSession } = await import('./sessionRepair.js')

    await expect(findLiveSession('grok', CWD, STARTED_AT)).resolves.toEqual({ sessionId: id, transcriptPath: file })
  })

  it('reads the .cwd sidecar used by Grok for a long-path hash directory', async () => {
    const home = tempRoot()
    const id = '98ee3dac-175e-46cb-9cee-cf41cafe70d2'
    const group = join(home, 'sessions', 'cwd-hash-123')
    const file = join(group, id, 'updates.jsonl')
    mkdirSync(join(file, '..'), { recursive: true })
    writeFileSync(join(group, '.cwd'), `${CWD}\n`)
    writeFileSync(file, '{}\n')
    vi.resetModules()
    process.env.GROK_HOME = home
    const { findLiveSession } = await import('./sessionRepair.js')

    await expect(findLiveSession('grok', CWD, STARTED_AT)).resolves.toEqual({ sessionId: id, transcriptPath: file })
  })
})

/** A codex rollout-shaped transcript: session_meta line one, under <codexHome>/sessions/. */
function writeCodexRollout(codexHome: string, id: string, cwd: string, mtimeMs: number): string {
  const dir = join(codexHome, 'sessions')
  mkdirSync(dir, { recursive: true })
  const file = join(dir, `rollout-2026-08-03T09-00-00-${id}.jsonl`)
  writeFileSync(file, `${JSON.stringify({ type: 'session_meta', payload: { id, cwd } })}\n`)
  utimesSync(file, new Date(mtimeMs), new Date(mtimeMs))
  return file
}

describe('session repair — Codex profiles', () => {
  it('scans the agent\'s own codexHome profile, not the default', async () => {
    const profile = tempRoot()
    const id = 'a1b2c3d4-1111-4a4a-8a8a-000000000001'
    const file = writeCodexRollout(profile, id, CWD, STARTED_AT + 5_000)
    vi.resetModules()
    const { findLiveSession } = await import('./sessionRepair.js')

    await expect(findLiveSession('codex', CWD, STARTED_AT, { codexHome: profile, bornOnly: true }))
      .resolves.toEqual({ sessionId: id, transcriptPath: file })
  })

  it('finds nothing when no codexHome override is given and the rollout lives in a custom profile', async () => {
    const profile = tempRoot()
    const defaultHome = tempRoot() // an empty stand-in default, so the assertion cannot depend on this machine's real ~/.codex
    const id = 'a1b2c3d4-1111-4a4a-8a8a-000000000002'
    writeCodexRollout(profile, id, CWD, STARTED_AT + 5_000)
    vi.resetModules()
    process.env.CODEX_HOME = defaultHome
    const { findLiveSession } = await import('./sessionRepair.js')

    try {
      // No opts.codexHome: falls back to the default CODEX_HOME, which does not contain this rollout.
      await expect(findLiveSession('codex', CWD, STARTED_AT, { bornOnly: true })).resolves.toBeNull()
    } finally {
      delete process.env.CODEX_HOME
    }
  })
})

describe('session repair — a Codex process names its own rollout', () => {
  // On a Mac the live cases need the process-image helper, compiled once by the release's builder: 1.5 s of a compiler
  // idle, more loaded, inside the first live case's budget, and nothing the cases are about. Linux has no helper to
  // build. A build that fails is said by the live cases, which ask for it again; the others never need it.
  beforeAll(() => { if (process.platform === 'darwin') try { darwinProcessImages() } catch { /* said by the live cases */ } }, 120_000)
  // The engine lookup reads PATH: never the worker's, whose folders decide what engineBin.ts covers (#4983). The live
  // cases run the system's ps and lsof by name. The file's afterEach unstubs it.
  beforeEach(() => { vi.stubEnv('PATH', SYSTEM_FOLDERS.join(delimiter)) })
  it('reads the native child of the npm launcher, never another launcher or a nested tool', async () => {
    const { processFilesOf } = await import('./sessionRepair.js')
    const own = '/tmp/profile/sessions/rollout-own.jsonl'
    const sibling = '/tmp/profile/sessions/rollout-sibling.jsonl'
    const files = vi.fn(async (pid: number) => pid === 43 ? [own] : pid === 50 ? [sibling] : ['/dev/null'])
    const rows = [
      { pid: 42, parentPid: 1, executable: '/usr/bin/node', args: 'node /opt/codex/bin/codex.js' },
      { pid: 43, parentPid: 42, executable: '/opt/vendor/codex', args: '/opt/vendor/codex' },
      { pid: 50, parentPid: 1, executable: '/opt/vendor/codex', args: '/opt/vendor/codex' },
      { pid: 51, parentPid: 43, executable: '/opt/vendor/codex', args: '/opt/vendor/codex' },
    ]
    await expect(processFilesOf('codex', 42, { sources: nativeConversationFixture(files, async () => rows) })).resolves.toEqual(['/dev/null', own])
    expect(files.mock.calls.map(([pid]) => pid)).toEqual([42, 43, 42, 43, 42, 43])
    // macOS's comm column can truncate the full Node path; argv still names the executable.
    await expect(processFilesOf('codex', 42, { sources: nativeConversationFixture(files, async () => rows.map(row => row.pid === 42
      ? { ...row, executable: '/Users/demo/.ha', args: '/Users/demo/.harness/node/bin/node /tmp/bin/codex' } : row)) }))
      .resolves.toEqual(['/dev/null', own])
    await expect(processFilesOf('codex', 42, { sources: nativeConversationFixture(files, async () => null) })).rejects.toThrow('graph is incomplete')
    await expect(processFilesOf('codex', 42, { sources: nativeConversationFixture(files, async () => []) })).resolves.toEqual([])
    await expect(processFilesOf('codex', 42, { sources: nativeConversationFixture(files, async () => rows.filter(row => row.pid !== 43)) })).resolves.toEqual(['/dev/null'])
    await expect(processFilesOf('codex', 42, { sources: nativeConversationFixture(files, async () => [...rows, { ...rows[1], pid: 44 }]) })).rejects.toThrow('more than one native child')
    // A native process owns its file directly. No walk into the tools it launched.
    const table = vi.fn(async () => rows)
    await expect(processFilesOf('codex', 43, { sources: nativeConversationFixture(files, table) })).resolves.toEqual([own])
    expect(table).toHaveBeenCalledTimes(3)
    await expect(processFilesOf('codex', 51, { sources: nativeConversationFixture(files, table) })).resolves.toEqual(['/dev/null'])
  })

  it('does not give a starting process the only sibling rollout before its own file opens', async () => {
    // Native source tests supply the helper the bundle embeds: a missing one is itself a held identity, never a
    // permissive ps/lsof fallback.
    if (process.platform === 'darwin') vi.stubGlobal('__DARWIN_PROCESS_IMAGES__', darwinProcessImages())
    const profile = tempRoot()
    const sibling = 'a1b2c3d4-1111-4a4a-8a8a-000000000009'
    writeCodexRollout(profile, sibling, CWD, Date.now())
    vi.resetModules()
    const { openFileSessionOf, findLiveSession } = await import('./sessionRepair.js')
    // October 6 full E2E: two Codex processes start together, but only one has written
    // its rollout yet. This process holds neither: a directory match is not ownership.
    // A private idle process has a stable empty pool. Inspecting the Vitest parent would
    // include this lookup's own short-lived ps/lsof children and cannot prove completeness.
    const starting = spawn(process.execPath, ['-e', 'console.log("ready"); setTimeout(() => process.exit(0), 30_000)'], { stdio: ['ignore', 'pipe', 'ignore'] })
    try {
      await new Promise<void>(resolve => starting.stdout!.once('data', () => resolve()))
      await expect(openFileSessionOf('codex', starting.pid!, join(profile, 'sessions'), CWD)).resolves.toBeNull()
      await expect(findLiveSession('codex', CWD, Date.now() - 1_000,
        { codexHome: profile, bornOnly: true, pid: starting.pid! })).resolves.toBeNull()
    } finally { starting.kill(); vi.unstubAllGlobals() }
  })

  it('names a fork among its siblings by the rollout its process holds open, where a scan must refuse', async () => {
    const profile = tempRoot()
    const fork = 'a1b2c3d4-1111-4a4a-8a8a-000000000003'
    const sibling = 'a1b2c3d4-1111-4a4a-8a8a-000000000004'
    const forkFile = writeCodexRollout(profile, fork, CWD, STARTED_AT + 1_000)
    const siblingFile = writeCodexRollout(profile, sibling, CWD, STARTED_AT + 2_000)
    const elsewhere = writeCodexRollout(tempRoot(), 'a1b2c3d4-1111-4a4a-8a8a-000000000005', CWD, STARTED_AT)
    vi.resetModules()
    const { openFileSessionOf, findLiveSession } = await import('./sessionRepair.js')
    const sessions = join(profile, 'sessions')
    // Two born in the folder since the process started: guessing would wire a tile to a sibling.
    await expect(findLiveSession('codex', CWD, STARTED_AT, { codexHome: profile, bornOnly: true })).resolves.toBeNull()
    // The process holds one of them open, beside files that are not rollouts or not this profile's.
    const held = async () => [forkFile, '/dev/null', join(profile, 'notes.jsonl'), elsewhere]
    await expect(openFileSessionOf('codex', 42, sessions, CWD, { sources: nativeConversationFixture(held) })).resolves.toEqual({ sessionId: fork, transcriptPath: realpathSync(forkFile) })
    // Two held, or one for another folder: nothing, rather than a guess.
    await expect(openFileSessionOf('codex', 42, sessions, CWD, { sources: nativeConversationFixture(async () => [forkFile, siblingFile]) })).rejects.toThrow('more than one open rollout')
    await expect(openFileSessionOf('codex', 42, sessions, '/Users/demo/elsewhere', { sources: nativeConversationFixture(held) })).rejects.toThrow('could not be compared conclusively')
    await expect(openFileSessionOf('codex', 42, sessions, CWD, { sources: nativeConversationFixture(async () => []) })).resolves.toBeNull()
  })

  it('reads a live process\'s open files, and binds the repair to the rollout it holds', async () => {
    if (process.platform === 'darwin') vi.stubGlobal('__DARWIN_PROCESS_IMAGES__', darwinProcessImages())
    const profile = tempRoot()
    const fork = 'a1b2c3d4-1111-4a4a-8a8a-000000000006'
    const forkFile = writeCodexRollout(profile, fork, CWD, STARTED_AT + 1_000)
    writeCodexRollout(profile, 'a1b2c3d4-1111-4a4a-8a8a-000000000007', CWD, STARTED_AT + 2_000)
    // A stand-in for Codex: a process that keeps its rollout open.
    const holder = spawn(process.execPath, ['-e', 'require("fs").openSync(process.argv[1], "r"); setTimeout(() => process.exit(0), 30_000)', forkFile], { stdio: 'ignore' })
    try {
      vi.resetModules()
      const { findLiveSession, openFiles } = await import('./sessionRepair.js')
      await vi.waitFor(async () => expect(await openFiles(holder.pid!)).toContain(realpathSync(forkFile)), { timeout: 10_000, interval: 100 })
      await expect(findLiveSession('codex', CWD, STARTED_AT, { codexHome: profile, bornOnly: true, pid: holder.pid! }))
        .resolves.toEqual({ sessionId: fork, transcriptPath: realpathSync(forkFile) })
      // A fork can read the source while copying it. The descriptor alone cannot
      // turn that known parent into the new process's current conversation.
      await expect(findLiveSession('codex', CWD, STARTED_AT,
        { codexHome: profile, bornOnly: true, pid: holder.pid!, excludedSessionId: fork })).resolves.toBeNull()
      expect(await openFiles(-1)).toEqual([])
      vi.unstubAllGlobals()
    } finally {
      holder.kill()
    }
  })
})

// A home the person moved in their shell profile (CLAUDE_CONFIG_DIR, CODEX_HOME: lib/engineHomes.ts) is where
// the engine they start by hand writes: Claude Code its transcript and its process record, Codex its rollout.
// With no start-up hook to name the conversation (the engine's hooks not installed there yet, or the hook
// lost to a daemon restart), the process repair is all that binds it, and it looked in the default folders
// alone: the agent in a moved home stayed without a conversation.
describe('session repair — homes the person moved', () => {
  const lines = (...records: object[]) => `${records.map(r => JSON.stringify(r)).join('\n')}\n`
  async function moved(claudeHome: string, codexHome: string) {
    // Empty stand-in defaults, so nothing depends on this machine's own ~/.claude or ~/.codex.
    process.env.CODEX_HOME = tempRoot()
    const loaded = await load(join(tempRoot(), 'projects'))
    const homes = await import('./engineHomes.js')
    homes.adoptEngineHomes({ CLAUDE_CONFIG_DIR: claudeHome, CODEX_HOME: codexHome }, { claudeHome: '/nowhere/.claude', codexHome: '/nowhere/.codex' })
    return loaded
  }
  afterEach(async () => {
    delete process.env.CODEX_HOME
    clearEngineHomeFixture(process.env.ADAPTER_DATA_DIR!)
    ;(await import('./engineHomes.js')).resetEngineHomes()
  })

  it('Claude Code: the process record and the transcript in CLAUDE_CONFIG_DIR', async () => {
    const claudeHome = tempRoot()
    const id = '11111111-2222-4333-8444-555555555501'
    writeTranscript(join(claudeHome, 'projects'), 'project', id, CWD, STARTED_AT + 5_000)
    mkdirSync(join(claudeHome, 'sessions'))
    writeFileSync(join(claudeHome, 'sessions', '77.json'), JSON.stringify({ pid: 77, cwd: CWD, sessionId: id, procStart: new Date(STARTED_AT).toUTCString() }))
    const { processSessionOf, findLiveSession } = await moved(claudeHome, tempRoot())
    const transcriptPath = join(claudeHome, 'projects', 'project', `${id}.jsonl`)
    await expect(processSessionOf('claude', 77, CWD, STARTED_AT)).resolves.toEqual({ sessionId: id, transcriptPath })
    // An exact native process claim can resume that parent despite a fallback exclusion.
    await expect(findLiveSession('claude', CWD, STARTED_AT, { bornOnly: true, pid: 77, excludedSessionId: id }))
      .resolves.toEqual({ sessionId: id, transcriptPath })
    // And by the folder scan, when there is no process record to read.
    await expect(findLiveSession('claude', CWD, STARTED_AT, { bornOnly: true })).resolves.toEqual({ sessionId: id, transcriptPath })
  })

  it('Claude Code: a sub-agent\'s transcript in the moved home is still never an agent of its own', async () => {
    const claudeHome = tempRoot()
    const file = join(claudeHome, 'projects', 'proj', 'p-sess', 'subagents', 'agent-a1.jsonl')
    mkdirSync(join(file, '..'), { recursive: true })
    writeFileSync(file, lines({ type: 'user', cwd: CWD }))
    utimesSync(file, new Date(STARTED_AT + 60_000), new Date(STARTED_AT + 60_000))
    const { findLiveSession } = await moved(claudeHome, tempRoot())
    await expect(findLiveSession('claude', CWD, STARTED_AT, { bornOnly: true })).resolves.toBeNull()
  })

  it('Codex: the rollout in CODEX_HOME, by the file its process holds open and by the folder scan', async () => {
    const codexHome = tempRoot()
    const id = 'a1b2c3d4-1111-4a4a-8a8a-000000000101'
    const file = writeCodexRollout(codexHome, id, CWD, STARTED_AT + 5_000)
    const { openFileSessionOf, findLiveSession } = await moved(tempRoot(), codexHome)
    await expect(findLiveSession('codex', CWD, STARTED_AT, { bornOnly: true })).resolves.toEqual({ sessionId: id, transcriptPath: file })
    const roots = [join(process.env.CODEX_HOME!, 'sessions'), join(codexHome, 'sessions')]
    await expect(openFileSessionOf('codex', 42, roots, CWD, { sources: nativeConversationFixture(async () => [file]) })).resolves.toEqual({ sessionId: id, transcriptPath: realpathSync(file) })
    // One conversation in each home for this folder: two agents, and no guess.
    writeCodexRollout(process.env.CODEX_HOME!, 'a1b2c3d4-1111-4a4a-8a8a-000000000102', CWD, STARTED_AT + 6_000)
    await expect(findLiveSession('codex', CWD, STARTED_AT, { bornOnly: true })).resolves.toBeNull()
  })
})

describe('a Claude Code conversation continued in another file (continuationOf)', () => {
  it('follows a continued-in marker to the new session file', async () => {
    const dir = tempRoot()
    const oldPath = join(dir, 'old-session.jsonl')
    const newId = 'b6758945-6852-4214-8a42-2b448d8ad391'
    writeFileSync(
      oldPath,
      [
        JSON.stringify({ type: 'session', cwd: CWD, id: 'old-session' }),
        JSON.stringify({ type: 'continued-in', sessionId: 'old-session', continuedInSessionId: newId }),
      ].join('\n') + '\n',
    )
    writeFileSync(join(dir, `${newId}.jsonl`), [
      JSON.stringify({ type: 'session', cwd: CWD, id: newId }),
      JSON.stringify({ type: 'user', sessionId: newId, message: { role: 'user', content: 'carry on' } }),
    ].join('\n') + '\n')

    await expect(claudeContinuation(oldPath)).resolves.toEqual({
      sessionId: newId,
      transcriptPath: join(dir, `${newId}.jsonl`),
    })
  })

  it('returns null when the transcript has not rotated', async () => {
    const dir = tempRoot()
    const path = join(dir, 'session.jsonl')
    writeFileSync(path, `${JSON.stringify({ type: 'session', cwd: CWD, id: 'session' })}\n`)
    await expect(claudeContinuation(path)).resolves.toBeNull()
  })

  it('returns null when the continued-in target file does not exist yet', async () => {
    const dir = tempRoot()
    const oldPath = join(dir, 'old-session.jsonl')
    writeFileSync(
      oldPath,
      `${JSON.stringify({ type: 'continued-in', continuedInSessionId: 'not-written-yet' })}\n`,
    )
    await expect(claudeContinuation(oldPath)).resolves.toBeNull()
  })

  it('finds the marker even past a large tail (bounded read)', async () => {
    const dir = tempRoot()
    const oldPath = join(dir, 'old-session.jsonl')
    const newId = 'b6758945-6852-4214-8a42-2b448d8ad391'
    const filler = JSON.stringify({ type: 'assistant', text: 'x'.repeat(200) })
    const lines = Array.from({ length: 50 }, () => filler)
    lines.push(JSON.stringify({ type: 'continued-in', continuedInSessionId: newId }))
    writeFileSync(oldPath, lines.join('\n') + '\n')
    writeFileSync(join(dir, `${newId}.jsonl`), [
      JSON.stringify({ type: 'session', cwd: CWD, id: newId }),
      JSON.stringify({ type: 'assistant', sessionId: newId, message: { role: 'assistant', content: 'hello' } }),
    ].join('\n') + '\n')

    await expect(claudeContinuation(oldPath)).resolves.toEqual({
      sessionId: newId,
      transcriptPath: join(dir, `${newId}.jsonl`),
    })
  })

  it('does not follow the marker to a background session nobody has spoken in', async () => {
    // `claude` writes the same marker when it moves a session to the BACKGROUND, and that file holds
    // two bookkeeping lines forever while the conversation goes on in the original. Following it left
    // the agent on an empty session, and Open then asked `--resume` for an id the CLI refuses because
    // it is running in the background (#262 follow-up, measured on a real transcript).
    const dir = tempRoot()
    const oldPath = join(dir, 'old-session.jsonl')
    const newId = '47a2bb52-5511-40ba-a9fb-8390572bc3de'
    writeFileSync(oldPath, [
      JSON.stringify({ type: 'user', sessionId: 'old-session', message: { role: 'user', content: 'hi' } }),
      JSON.stringify({ type: 'continued-in', sessionId: 'old-session', continuedInSessionId: newId }),
    ].join('\n') + '\n')
    const background = join(dir, `${newId}.jsonl`)
    writeFileSync(background, [
      JSON.stringify({ type: 'ai-title', sessionId: newId, title: 'Merge PR' }),
      JSON.stringify({ type: 'agent-name', sessionId: newId, name: 'harness Merge PR' }),
    ].join('\n') + '\n')

    await expect(claudeContinuation(oldPath)).resolves.toBeNull()

    // The pass after its first turn lands binds it, so a real continuation is only ever deferred.
    writeFileSync(background, [
      JSON.stringify({ type: 'ai-title', sessionId: newId, title: 'Merge PR' }),
      JSON.stringify({ type: 'user', sessionId: newId, message: { role: 'user', content: 'carry on' } }),
    ].join('\n') + '\n')
    await expect(claudeContinuation(oldPath)).resolves.toEqual({ sessionId: newId, transcriptPath: background })
  })

  it.each(['x', '漢', '📘'])('follows a continuation past the byte cap with %s bookkeeping', async (character) => {
    // A rollover can open on a `file-history-snapshot` big enough to push the first turn out of the
    // head this check reads. What it rules out is two short lines, so size alone answers for a file
    // larger than the bound — the bound must never be the thing that refuses a real conversation.
    const dir = tempRoot()
    const oldPath = join(dir, 'old-session.jsonl')
    const newId = 'c1d2e3f4-5511-40ba-a9fb-8390572bc3de'
    writeFileSync(oldPath, `${JSON.stringify({ type: 'continued-in', continuedInSessionId: newId })}\n`)
    const nextPath = join(dir, `${newId}.jsonl`)
    writeFileSync(nextPath, [
      JSON.stringify({ type: 'file-history-snapshot', sessionId: newId, blob: character.repeat(300 * 1024) }),
      JSON.stringify({ type: 'user', sessionId: newId, message: { role: 'user', content: 'carry on' } }),
    ].join('\n') + '\n')

    await expect(claudeContinuation(oldPath)).resolves.toEqual({ sessionId: newId, transcriptPath: nextPath })

    // Small Unicode-only bookkeeping is still an empty background session, not a conversation.
    writeFileSync(nextPath, JSON.stringify({ type: 'ai-title', title: character.repeat(12) }) + '\n')
    await expect(claudeContinuation(oldPath)).resolves.toBeNull()
  })

  it('returns null for a missing file', async () => {
    await expect(claudeContinuation('/nonexistent/path/session.jsonl')).resolves.toBeNull()
  })
})

describe('findResumedTranscript', () => {
  // A `claude --resume <id>` / `codex resume <id>` names its session on argv, and discovery binds that
  // id without waiting for a hook — but only to a transcript this machine actually holds, because the
  // registry refuses a claude/codex session with no file behind it.
  it('finds a claude transcript by its id across the project folders', async () => {
    const root = tempRoot()
    const id = 'f56f0a36-aa58-4af1-a6e2-a77386122332'
    writeTranscript(root, '-home-agent-abc', id, '/home/agent/abc', STARTED_AT)
    writeTranscript(root, '-home-agent-proj', 'other-session', '/home/agent/proj', STARTED_AT)
    const { findResumedTranscript } = await load(root)

    await expect(findResumedTranscript('claude', id)).resolves.toBe(join(root, '-home-agent-abc', `${id}.jsonl`))
    await expect(findResumedTranscript('claude', 'f56f0a36-0000-4af1-a6e2-a77386122332')).resolves.toBeNull()
  })

  it('finds a codex rollout under the agent\'s own profile', async () => {
    const profile = tempRoot()
    const id = 'a1b2c3d4-1111-4a4a-8a8a-000000000003'
    const file = writeCodexRollout(profile, id, CWD, STARTED_AT)
    vi.resetModules()
    const { findResumedTranscript } = await import('./sessionRepair.js')

    await expect(findResumedTranscript('codex', id, { codexHome: profile })).resolves.toBe(file)
  })

  // A home the person moved in their shell profile (CLAUDE_CONFIG_DIR, CODEX_HOME: lib/engineHomes.ts)
  // holds the conversations their engine wrote there, and the registry takes them (#779). A resume of one
  // typed into a pane was looked for in the default folders alone, found nowhere, and never bound.
  it('finds a conversation in a home the person moved, Claude Code\'s and Codex\'s', async () => {
    const claudeHome = tempRoot()
    const codexHome = tempRoot()
    const claudeId = 'f56f0a36-aa58-4af1-a6e2-a77386122399'
    const codexId = 'a1b2c3d4-1111-4a4a-8a8a-000000000099'
    writeTranscript(join(claudeHome, 'projects'), '-w', claudeId, CWD, STARTED_AT)
    const rollout = writeCodexRollout(codexHome, codexId, CWD, STARTED_AT)
    const { findResumedTranscript } = await load(tempRoot())
    const homes = await import('./engineHomes.js')
    homes.adoptEngineHomes({ CLAUDE_CONFIG_DIR: claudeHome, CODEX_HOME: codexHome }, { claudeHome: '/nowhere/.claude', codexHome: '/nowhere/.codex' })
    try {
      await expect(findResumedTranscript('claude', claudeId)).resolves.toBe(join(claudeHome, 'projects', '-w', `${claudeId}.jsonl`))
      await expect(findResumedTranscript('codex', codexId)).resolves.toBe(rollout)
      // An agent's own Codex profile is its only home.
      await expect(findResumedTranscript('codex', codexId, { codexHome: tempRoot() })).resolves.toBeNull()
    } finally {
      clearEngineHomeFixture(process.env.ADAPTER_DATA_DIR!)
      homes.resetEngineHomes()
    }
  })

  // An agent that went on in another home leaves its first copy where it was, under the same id.
  describe('with a copy of the conversation in two homes', () => {
    const id = 'f56f0a36-aa58-4af1-a6e2-a77386122377'
    /** The default home and a moved one, [id]'s transcript in those named. */
    async function homes(...holding: ('default' | 'moved')[]) {
      const home = { default: tempRoot(), moved: tempRoot() }
      const copy = (name: 'default' | 'moved') => join(home[name], 'projects', '-w', `${id}.jsonl`)
      for (const name of ['default', 'moved'] as const) mkdirSync(join(home[name], 'projects'))
      for (const name of holding) writeTranscript(join(home[name], 'projects'), '-w', id, CWD, STARTED_AT)
      const repair = await load(join(home.default, 'projects'))
      const engineHomes = await import('./engineHomes.js')
      engineHomes.adoptEngineHomes({ CLAUDE_CONFIG_DIR: home.moved }, { claudeHome: home.default, codexHome: '/nowhere/.codex' })
      return { home, copy, repair }
    }
    /** What a Claude Code process running in [home] says of itself. */
    const record = (home: string) => {
      mkdirSync(join(home, 'sessions'))
      writeFileSync(join(home, 'sessions', '77.json'), JSON.stringify({ pid: 77, cwd: CWD, sessionId: id, procStart: new Date(STARTED_AT).toUTCString() }))
    }
    afterEach(async () => {
      clearEngineHomeFixture(process.env.ADAPTER_DATA_DIR!)
      ;(await import('./engineHomes.js')).resetEngineHomes()
    })

    it('finds the one in the home it is given, and never guesses without one', async () => {
      const { home, copy, repair } = await homes('default', 'moved')
      await expect(repair.findResumedTranscript('claude', id, { claudeHome: home.moved })).resolves.toBe(copy('moved'))
      await expect(repair.findResumedTranscript('claude', id, { claudeHome: home.default })).resolves.toBe(copy('default'))
      await expect(repair.findResumedTranscript('claude', id)).rejects.toThrow('Conversation identity is held')
      await expect(repair.findResumedTranscript('claude', id, { claudeHome: null })).rejects.toThrow('Conversation identity is held')
    })

    // A row back in the default names no home. The path it knew says which home was its own, and a launch that names none
    // says where a resume would look.
    describe.each(['claude', 'codex'] as const)('for a row that names no home and has lost its file: %s', engine => {
      const folder = engine === 'claude' ? 'projects' : 'sessions', variable = engine === 'claude' ? 'CLAUDE_CONFIG_DIR' : 'CODEX_HOME'
      async function lost(from: string | 'default' | 'moved', ...holding: ('default' | 'moved')[]) {
        const home = { default: tempRoot(), moved: tempRoot() }, copies: Partial<typeof home> = {}
        for (const name of holding) {
          if (engine === 'claude') writeTranscript(join(home[name], folder), '-w', id, CWD, STARTED_AT)
          copies[name] = engine === 'claude' ? join(home[name], folder, '-w', `${id}.jsonl`) : writeCodexRollout(home[name], id, CWD, STARTED_AT)
        }
        vi.stubEnv('CODEX_HOME', home.default)
        const repair = await load(join(home.default, 'projects'))
        ;(await import('./engineHomes.js')).adoptEngineHomes({ [variable]: home.moved }, { claudeHome: home.default, codexHome: home.default })
        const transcriptPath = join(from === 'default' || from === 'moved' ? home[from] : from, folder, 'gone', `${id}.jsonl`)
        return { home, copies, find: () => repair.findResumedTranscript(engine, id, { claudeHome: null, transcriptPath }) }
      }

      it.each(['default', 'moved'] as const)('finds the one in the home its path was in, with a copy in the other: %s', async from => {
        const { copies, find } = await lost(from, 'default', 'moved')
        await expect(find()).resolves.toBe(copies[from])
      })

      it('finds none when only a home it has left holds a copy', async () => {
        const { find } = await lost('default', 'moved')
        await expect(find()).resolves.toBeNull()
      })

      it('finds the one in the home a launch that names none runs in now', async () => {
        const back = await lost('moved', 'default')
        await expect(back.find()).resolves.toBe(back.copies.default)
        const { home, copies, find } = await lost('default', 'moved')
        vi.stubEnv(variable, home.moved)
        await expect(find()).resolves.toBe(copies.moved)
      })

      it('looks in every known home when its path was in none, and never guesses between two', async () => {
        const one = await lost('/nowhere', 'moved')
        await expect(one.find()).resolves.toBe(one.copies.moved)
        const { find } = await lost('/nowhere', 'default', 'moved')
        await expect(find()).rejects.toThrow('Conversation identity is held')
      })
    })

    it('finds none in a home that has none, whatever another holds', async () => {
      const { home, repair } = await homes('default')
      await expect(repair.findResumedTranscript('claude', id, { claudeHome: home.moved })).resolves.toBeNull()
    })

    it('finds the one in the home whose record names the process', async () => {
      const { home, copy, repair } = await homes('default', 'moved')
      record(home.moved)
      await expect(repair.findLiveSession('claude', CWD, STARTED_AT, { pid: 77, bornOnly: true })).resolves.toEqual({ sessionId: id, transcriptPath: copy('moved') })
      await expect(repair.processSessionOf('claude', 77, CWD, STARTED_AT)).resolves.toEqual({ sessionId: id, transcriptPath: copy('moved') })
    })

    it('a process whose own home has no copy yet is not given the one it left', async () => {
      const { home, repair } = await homes('default')
      record(home.moved)
      await expect(repair.processSessionEvidence('claude', 77, CWD, STARTED_AT)).resolves.toMatchObject({ session: null, unwritten: id })
    })

    it('homes that share their folders by a link hold one copy', async () => {
      const { home, copy, repair } = await homes('default')
      record(home.default)
      rmSync(join(home.moved, 'projects'), { recursive: true })
      for (const folder of ['projects', 'sessions']) symlinkSync(join(home.default, folder), join(home.moved, folder), 'junction')
      await expect(repair.processSessionOf('claude', 77, CWD, STARTED_AT)).resolves.toEqual({ sessionId: id, transcriptPath: copy('default') })
    })

    it('Codex: finds the one in the agent\'s own home', async () => {
      const [left, runs] = [tempRoot(), tempRoot()]
      writeCodexRollout(left, id, CWD, STARTED_AT)
      const rollout = writeCodexRollout(runs, id, CWD, STARTED_AT)
      vi.stubEnv('CODEX_HOME', left)
      const { repair } = await homes()
      await expect(repair.findResumedTranscript('codex', id, { codexHome: runs })).resolves.toBe(rollout)
    })
  })

  it('never treats an argv value that is not a session id as one', async () => {
    const root = tempRoot()
    const { findResumedTranscript } = await load(root)
    await expect(findResumedTranscript('claude', '../../etc/passwd')).resolves.toBeNull()
    await expect(findResumedTranscript('cursor', 'f56f0a36-aa58-4af1-a6e2-a77386122332')).resolves.toBeNull()
  })
})

it.each(['local', 'utc'])('recovers an old Claude process in a busy project from its native %s record', async zone => {
  const home = tempRoot(); const root = join(home, 'projects')
  const id = '11111111-2222-4333-8444-555555555555'
  writeTranscript(root, 'project', id, CWD, STARTED_AT)
  writeTranscript(root, 'project', 'another-session', CWD, STARTED_AT)
  mkdirSync(join(home, 'sessions'))
  const procStart = zone === 'utc' ? new Date(STARTED_AT).toUTCString().replace(/ GMT$/, '') : new Date(STARTED_AT).toString()
  writeFileSync(join(home, 'sessions', '77.json'), JSON.stringify({ pid: 77, cwd: CWD, sessionId: id, procStart }))
  const { findLiveSession } = await load(root)
  expect(await findLiveSession('claude', CWD, STARTED_AT, { pid: 77, bornOnly: true })).toMatchObject({ sessionId: id })
})
it.each(['bad pid', 'bad start', 'missing file', 'bad json', 'different pid', 'different start', 'missing start', 'different cwd', 'missing cwd', 'missing id', 'invalid id', 'missing history'])('refuses stale/invalid Claude native metadata: %s', async mode => {
  const home = tempRoot(); const root = join(home, 'projects'); mkdirSync(root)
  const { processSessionOf } = await load(root)
  const record: Record<string, unknown> = { pid: 77, cwd: CWD, sessionId: '11111111-2222-4333-8444-555555555555', procStart: new Date(STARTED_AT).toUTCString() }
  if (mode === 'different pid') record.pid = 78
  if (mode === 'different start') record.procStart = new Date(STARTED_AT + 1000).toUTCString()
  if (mode === 'missing start') delete record.procStart
  if (mode === 'different cwd') record.cwd = '/different'
  if (mode === 'missing cwd') delete record.cwd
  if (mode === 'missing id') delete record.sessionId
  if (mode === 'invalid id') record.sessionId = '../escape'
  mkdirSync(join(home, 'sessions'))
  if (mode !== 'missing file') writeFileSync(join(home, 'sessions', '77.json'), mode === 'bad json' ? '{' : JSON.stringify(record))
  const result = processSessionOf('claude', mode === 'bad pid' ? -1 : 77, CWD, mode === 'bad start' ? NaN : STARTED_AT)
  if (['bad json', 'different cwd', 'missing start', 'missing cwd', 'missing id', 'invalid id'].includes(mode)) {
    await expect(result).rejects.toThrow('Conversation identity is held')
  } else await expect(result).resolves.toBeNull()
})

// Claude Code on Windows writes no `procStart`: its record names the process's creation time as a decimal FILETIME
// (`procStartFt`, 100 ns ticks since 1601). Every such record was held as invalid, so no Windows Claude agent was
// identified by its own record. It names this process only at this start, to the millisecond, and never another's.
describe('Claude Code\'s Windows process record (procStartFt)', () => {
  const id = '11111111-2222-4333-8444-555555555555'
  const filetime = (ms: number, ticks = 0n) => String((BigInt(ms) + 11_644_473_600_000n) * 10_000n + ticks)
  const FT = filetime(STARTED_AT, 4_321n)
  async function find(fields: Record<string, unknown>, startedAt = STARTED_AT) {
    const home = tempRoot(); const root = join(home, 'projects')
    // A busy project: a scan by folder alone names neither, so only the record can.
    writeTranscript(root, 'project', id, CWD, STARTED_AT)
    writeTranscript(root, 'project', 'another-session', CWD, STARTED_AT)
    mkdirSync(join(home, 'sessions'))
    writeFileSync(join(home, 'sessions', '77.json'), JSON.stringify({ pid: 77, cwd: CWD, sessionId: id, ...fields }))
    const { findLiveSession } = await load(root)
    return findLiveSession('claude', CWD, startedAt, { pid: 77, bornOnly: true })
  }

  it('finds the session a record with only procStartFt names for this process', async () => {
    await expect(find({ procStartFt: FT })).resolves.toMatchObject({ sessionId: id })
  })

  it('never binds a procStartFt record of another start or another pid', async () => {
    await expect(find({ procStartFt: FT }, STARTED_AT + 1)).resolves.toBeNull()
    await expect(find({ pid: 78, procStartFt: FT })).resolves.toBeNull()
  })

  it.each([['non-numeric', '12x'], ['overlong', '1'.repeat(21)], ['not text', 7]])('holds the identity on a %s procStartFt', async (_, value) => {
    await expect(find({ procStartFt: value })).rejects.toThrow('Conversation identity is held')
  })

  it('reads procStartFt as the start when the record also has procStart', async () => {
    await expect(find({ procStartFt: filetime(STARTED_AT + 1_000), procStart: new Date(STARTED_AT).toUTCString() })).resolves.toBeNull()
  })
})

// Claude Code 2.1.354 on Linux writes `procStart` as its start in clock ticks since boot, the digits of
// `/proc/<pid>/stat` field 22 (read from a real record, `~/.claude/sessions/<pid>.json`, in a Linux container), never
// a date. Every such record was held as invalid, so no Linux Claude agent a hook did not bind was ever bound (#5902).
// The ticks are the process's own (`ProcessIdentity.startTicks`), which no step of the wall clock moves.
describe('Claude Code\'s Linux process record (procStart in clock ticks)', () => {
  const id = '11111111-2222-4333-8444-555555555555'
  const TICKS = 29_114_338
  const identity = (startTicks?: number) => ({ pid: 77, executable: 'claude', startMarker: new Date(STARTED_AT).toUTCString(),
    ...(startTicks === undefined ? {} : { startTicks }) })
  async function find(fields: Record<string, unknown>, startTicks: number | null = TICKS) {
    const home = tempRoot(); const root = join(home, 'projects')
    // A busy project: a scan by folder alone names neither, so only the record can.
    writeTranscript(root, 'project', id, CWD, STARTED_AT)
    writeTranscript(root, 'project', 'another-session', CWD, STARTED_AT)
    mkdirSync(join(home, 'sessions'))
    // The fields 2.1.354 writes beside the four read, so a record as it is reads.
    writeFileSync(join(home, 'sessions', '77.json'), JSON.stringify({ pid: 77, sessionId: id, cwd: CWD, startedAt: STARTED_AT + 900,
      procStart: String(TICKS), version: '2.1.354', kind: 'interactive', status: 'idle', ...fields }))
    const { findLiveSession, processSessionEvidence } = await load(root)
    // Each lookup starts only when a case asks for it: one left running rejects in the next case's homes.
    return { found: () => findLiveSession('claude', CWD, STARTED_AT, { pid: 77, bornOnly: true, expectedProcess: identity(startTicks ?? undefined) }), processSessionEvidence }
  }

  it('finds the session a record in ticks names for this process, by its own ticks', async () => {
    await expect((await find({})).found()).resolves.toMatchObject({ sessionId: id })
  })

  it('Stop\'s own read takes the same ticks', async () => {
    const { processSessionEvidence } = await find({})
    await expect(processSessionEvidence('claude', 77, CWD, STARTED_AT, undefined, TICKS)).resolves.toMatchObject({ session: { sessionId: id } })
  })

  it('never binds a record of other ticks or another pid', async () => {
    await expect((await find({}, TICKS + 1)).found()).resolves.toBeNull()
    await expect((await find({ pid: 78 })).found()).resolves.toBeNull()
  })

  it.each([['no ticks to compare', null, {}], ['ticks past a safe integer', TICKS, { procStart: '9'.repeat(16) }]] as const)(
    'holds the identity with %s, as before', async (_, ticks, fields) => {
      await expect((await find(fields, ticks)).found()).rejects.toThrow('Conversation identity is held')
    })
})

// Claude Code names its session in the record at once but writes the transcript only with the first prompt: a
// harness opened and never used held its binding, and Change agent waited on it forever (2026-10-21). Its own
// record is the whole answer: no conversation yet. A sibling's newer file in the same folder never stands in.
it('reads a Claude process whose conversation is not written yet as having none, never as a sibling\'s', async () => {
  const home = tempRoot(); const root = join(home, 'projects')
  const id = '11111111-2222-4333-8444-555555555556'
  writeTranscript(root, 'project', '11111111-2222-4333-8444-555555555557', CWD, STARTED_AT + 5_000)
  mkdirSync(join(home, 'sessions'))
  writeFileSync(join(home, 'sessions', '77.json'), JSON.stringify({ pid: 77, cwd: CWD, sessionId: id, procStart: new Date(STARTED_AT).toUTCString() }))
  const { findLiveSession, processSessionEvidence, processSessionOf } = await load(root)
  const proof = await processSessionEvidence('claude', 77, CWD, STARTED_AT)
  expect(proof).toMatchObject({ session: null, unwritten: id })
  expect(() => proof.verify()).not.toThrow()
  await expect(processSessionOf('claude', 77, CWD, STARTED_AT)).resolves.toBeNull()
  await expect(findLiveSession('claude', CWD, STARTED_AT, { pid: 77, bornOnly: true })).resolves.toBeNull()
  // Without the process's own record the folder scan still finds the newer file: that is the guess refused above.
  await expect(findLiveSession('claude', CWD, STARTED_AT, { bornOnly: true })).resolves.toMatchObject({ sessionId: '11111111-2222-4333-8444-555555555557' })
})

/**
 * Hermes keeps one store per HOME, and `hermes -p <name>` has its own. A repair that only asked
 * `<HERMES_HOME>/state.db` could never rebind a profile agent after a restart — its row is in a
 * database that store has never heard of (openharness#191).
 */
describe('database session repair', () => {
  const t = hasSqlite ? it : it.skip
  t.each(['opencode', 'kilo', 'devin'] as const)('never gives an unbound %s fork its known parent from a limited pool', async engine => {
    const data = tempRoot()
    vi.stubEnv('XDG_DATA_HOME', data)
    const home = join(data, engine, ...(engine === 'devin' ? ['cli'] : []))
    mkdirSync(home, { recursive: true })
    const db = join(home, engine === 'devin' ? 'sessions.db' : `${engine}.db`)
    const table = engine === 'devin' ? 'sessions' : 'session'
    const directory = engine === 'devin' ? 'working_directory' : 'directory'
    const created = engine === 'devin' ? 'created_at' : 'time_created'
    const updated = engine === 'devin' ? 'last_activity_at' : 'time_updated'
    const time = Math.trunc(STARTED_AT / (engine === 'devin' ? 1000 : 1)) + 5
    execFileSync('sqlite3', [db,
      `CREATE TABLE ${table} (id TEXT, ${directory} TEXT, parent_id TEXT, ${created} INTEGER, ${updated} INTEGER);`
      + `INSERT INTO ${table} VALUES ('parent','${CWD}',NULL,${time},${time});`])
    const { findLiveSession } = await load(tempRoot())
    const find = () => findLiveSession(engine, CWD, STARTED_AT, { bornOnly: true, excludedSessionId: 'parent' })
    await expect(find()).resolves.toBeNull()
    // LIMIT 2 can hide a third candidate. Filtering its two returned rows must
    // never make the remaining child look unique.
    execFileSync('sqlite3', [db,
      `INSERT INTO ${table} VALUES ('child','${CWD}',NULL,${time},${time - 1});`
      + `INSERT INTO ${table} VALUES ('sibling','${CWD}',NULL,${time},${time - 2});`])
    await expect(find()).resolves.toBeNull()
  })
})

/**
 * OpenCode 2 keeps its sessions in `session_v2` (same columns) and no longer writes `session`, which stays in a
 * store 1.x made and holds only what 1.x wrote; a fresh store has no `session` at all.
 */
describe('OpenCode 2 session repair', () => {
  const t = hasSqlite ? it : it.skip
  const time = STARTED_AT + 5

  async function find(statements: string[], options: { excludedSessionId?: string } = {}) {
    const data = tempRoot()
    vi.stubEnv('XDG_DATA_HOME', data)
    mkdirSync(join(data, 'opencode'), { recursive: true })
    execFileSync('sqlite3', [join(data, 'opencode', 'opencode.db'), statements.join(';')])
    const { findLiveSession } = await load(tempRoot())
    return findLiveSession('opencode', CWD, STARTED_AT, { bornOnly: true, ...options })
  }
  const table = (name: string) => `CREATE TABLE ${name} (id TEXT, directory TEXT, parent_id TEXT, time_created INTEGER, time_updated INTEGER)`
  const row = (name: string, id: string, parent: string | null = null, updated = time) =>
    `INSERT INTO ${name} VALUES ('${id}','${CWD}',${parent ? `'${parent}'` : 'NULL'},${time},${updated})`

  t('finds the session a process started in a store that has only OpenCode 2 tables', async () => {
    await expect(find([table('session_v2'), row('session_v2', 'ses_new')])).resolves.toEqual({ sessionId: 'ses_new' })
  })

  t('reads session_v2 alone when the store has both, never the v1 rows that stopped being written', async () => {
    // The stale v1 row of a session v2 took over would be a second candidate, and a v1-only one a wrong answer.
    await expect(find([table('session'), row('session', 'ses_stale'), table('session_v2'), row('session_v2', 'ses_new')]))
      .resolves.toEqual({ sessionId: 'ses_new' })
    await expect(find([table('session'), row('session', 'ses_stale'), table('session_v2')])).resolves.toBeNull()
  })

  t('keeps the rules it has: top-level sessions only, and nothing ambiguous', async () => {
    await expect(find([table('session_v2'), row('session_v2', 'ses_parent'), row('session_v2', 'ses_child', 'ses_parent')]))
      .resolves.toEqual({ sessionId: 'ses_parent' })
    await expect(find([table('session_v2'), row('session_v2', 'ses_a'), row('session_v2', 'ses_b', null, time - 1)])).resolves.toBeNull()
    await expect(find([table('session_v2'), row('session_v2', 'ses_a')], { excludedSessionId: 'ses_a' })).resolves.toBeNull()
  })

  t('still reads OpenCode 1\'s session table in a store without session_v2', async () => {
    await expect(find([table('session'), row('session', 'ses_v1')])).resolves.toEqual({ sessionId: 'ses_v1' })
  })
})

describe('hermes repair across profile homes', () => {
  const t = hasSqlite ? it : it.skip
  const SID_DEFAULT = '20260727_162325_e25264'
  const SID_PROFILE = '20260921_152236_a1b2c3'

  /** A home whose store holds one session started in `cwd`. */
  function hermesHome(root: string, sessionId: string | null, cwd = CWD): string {
    mkdirSync(root, { recursive: true })
    execFileSync('sqlite3', [join(root, 'state.db'),
      'CREATE TABLE sessions (id TEXT PRIMARY KEY, source TEXT NOT NULL, cwd TEXT, started_at REAL);'
      + (sessionId ? `INSERT INTO sessions VALUES ('${sessionId}','cli','${cwd}',${Math.trunc(STARTED_AT / 1000) + 5});` : '')])
    return root
  }

  async function loadWithHome(home: string) {
    vi.resetModules()
    process.env.CLAUDE_PROJECTS_DIR = home
    process.env.HERMES_HOME = home
    const homes = await import('../engines/hermes/home.js')
    homes.forgetHermesHomes()
    return import('./sessionRepair.js')
  }

  t('binds a profile session and says which home it came from', async () => {
    const home = tempRoot()
    hermesHome(home, null)                                          // the default store: no session here
    const demo = hermesHome(join(home, 'profiles', 'demo'), SID_PROFILE)
    const { findLiveSession } = await loadWithHome(home)

    expect(await findLiveSession('hermes', CWD, STARTED_AT, { bornOnly: true }))
      .toMatchObject({ sessionId: SID_PROFILE, hermesHome: demo })
  })

  t('a default-home session still binds, and names the default home', async () => {
    const home = tempRoot()
    hermesHome(home, SID_DEFAULT)
    hermesHome(join(home, 'profiles', 'demo'), null)
    const { findLiveSession } = await loadWithHome(home)

    expect(await findLiveSession('hermes', CWD, STARTED_AT, { bornOnly: true }))
      .toMatchObject({ sessionId: SID_DEFAULT, hermesHome: home })
  })

  t('refuses when two homes both claim the directory', async () => {
    // Same rule as two rows in one store: ambiguous is a refusal, not a coin toss — pointing an agent
    // at another agent's history is the failure this whole file exists to prevent.
    const home = tempRoot()
    hermesHome(home, SID_DEFAULT)
    hermesHome(join(home, 'profiles', 'demo'), SID_PROFILE)
    const { findLiveSession } = await loadWithHome(home)

    expect(await findLiveSession('hermes', CWD, STARTED_AT, { bornOnly: true })).toBeNull()
  })
  t('excludes a known parent from the complete Hermes pool while retaining its evidence', async () => {
    const home = hermesHome(tempRoot(), SID_DEFAULT)
    const { findLiveSession } = await loadWithHome(home)
    const find = () => findLiveSession('hermes', CWD, STARTED_AT, { bornOnly: true, excludedSessionId: SID_DEFAULT })
    await expect(find()).resolves.toBeNull()
    const childHome = hermesHome(join(home, 'profiles', 'demo'), SID_PROFILE)
    expect(await find()).toMatchObject({ sessionId: SID_PROFILE, hermesHome: childHome })
    execFileSync('sqlite3', [join(home, 'state.db'), "UPDATE sessions SET started_at = 'invalid';"])
    await expect(find()).rejects.toThrow('invalid discovery evidence')
  })

  // Hermes 0.23's unified runtime: `local-<sha256>` ids, source='local', the creating surface in created_source.
  const local = (n: number) => `local-${String(n).padStart(2, '0').repeat(32)}`
  /** A Hermes 0.23 store (with created_source) holding [id, source, created_source] rows started in CWD. */
  function unifiedHome(root: string, rows: Array<[string, string, string | null]>, created = true): string {
    mkdirSync(root, { recursive: true })
    const at = Math.trunc(STARTED_AT / 1000) + 5
    execFileSync('sqlite3', [join(root, 'state.db'),
      `CREATE TABLE sessions (id TEXT PRIMARY KEY, source TEXT NOT NULL, cwd TEXT, started_at REAL${created ? ', created_source TEXT' : ''});`
      + rows.map(([id, source, surface]) => `INSERT INTO sessions VALUES ('${id}','${source}','${CWD}',${at}`
        + `${created ? `,${surface === null ? 'NULL' : `'${surface}'`}` : ''});`).join('')])
    return root
  }
  const findUnified = async (rows: Array<[string, string, string | null]>, created = true) => {
    const { findLiveSession } = await loadWithHome(unifiedHome(tempRoot(), rows, created))
    return findLiveSession('hermes', CWD, STARTED_AT, { bornOnly: true })
  }

  t.each(['cli', 'tui'])('binds a unified-runtime session its %s created', async surface => {
    await expect(findUnified([[local(1), 'local', surface]])).resolves.toMatchObject({ sessionId: local(1) })
  })

  t('never binds, nor refuses the store for, a local row another surface or a sub-agent created', async () => {
    const others: Array<[string, string, string | null]> = [[local(2), 'local', 'acp'], [local(3), 'local', 'gui'],
      [local(4), 'local', 'kanban'], [local(5), 'subagent', null], [local(6), 'subagent', 'cli']]
    await expect(findUnified(others)).resolves.toBeNull()
    await expect(findUnified([[local(1), 'local', 'cli'], ...others])).resolves.toMatchObject({ sessionId: local(1) })
  })

  /** Run [work] with the clock [seconds] after the fixture rows started (STARTED_AT + 5s). */
  async function at<T>(seconds: number, work: () => Promise<T>): Promise<T> {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(STARTED_AT + 5_000 + seconds * 1000)
    try { return await work() } finally { vi.useRealTimers() }
  }

  t('waits while a fresh local row\'s creator is not stamped, rather than binding a sibling', async () => {
    await at(1, async () => {
      for (const unset of ['unknown', null, '']) {
        await expect(findUnified([[local(1), 'local', 'cli'], [local(2), 'local', unset]])).resolves.toBeNull()
      }
      await expect(findUnified([[local(1), 'local', 'cli'], [local(2), 'local', 'acp']])).resolves.toMatchObject({ sessionId: local(1) })
    })
  })

  t('stops waiting for a creator that was never stamped, so it cannot hold the folder for good', async () => {
    // An auxiliary-usage insert writes created_source='unknown', and nothing but the creator's own writes repairs it.
    await at(29, async () => {
      await expect(findUnified([[local(1), 'local', 'cli'], [local(2), 'local', 'unknown']])).resolves.toBeNull()
    })
    await at(31, async () => {
      for (const unset of ['unknown', null, '']) {
        await expect(findUnified([[local(1), 'local', 'cli'], [local(2), 'local', unset]])).resolves.toMatchObject({ sessionId: local(1) })
      }
      // A stale unstamped row alone is no pane's own: nothing to bind, and nothing refused.
      await expect(findUnified([[local(2), 'local', 'unknown']])).resolves.toBeNull()
      await expect(findUnified([[SID_DEFAULT, 'cli', null], [local(2), 'local', 'unknown']])).resolves.toMatchObject({ sessionId: SID_DEFAULT })
    })
  })

  t('reads a store holding both shapes, as a 0.23 store does after resuming an older session', async () => {
    // hermes_state_local_migration.py `bind_legacy_target`: a resumed session keeps its old id and label.
    await expect(findUnified([[SID_DEFAULT, 'cli', null]])).resolves.toMatchObject({ sessionId: SID_DEFAULT })
    await expect(findUnified([[SID_DEFAULT, 'cli', null], [local(1), 'local', 'acp']])).resolves.toMatchObject({ sessionId: SID_DEFAULT })
    await expect(findUnified([[SID_DEFAULT, 'cli', null], [local(1), 'local', 'cli']])).resolves.toBeNull() // two: ambiguous
  })

  t('reads a store from before created_source as before: a local row is no pane\'s own', async () => {
    await expect(findUnified([[SID_DEFAULT, 'cli', null]], false)).resolves.toMatchObject({ sessionId: SID_DEFAULT })
    await expect(findUnified([[local(1), 'local', null]], false)).resolves.toBeNull()
    await expect(findUnified([[SID_DEFAULT, 'cli', null], [local(1), 'local', null]], false)).resolves.toMatchObject({ sessionId: SID_DEFAULT })
  })

  t('skips the other id shapes Hermes stores (bg_, cron_, room_, api_, run_) before checking an id', async () => {
    // hermes_state_ids.py SESSION_ID_RECOGNIZERS: none is a pane's session, and none may refuse the store.
    const others: Array<[string, string, string | null]> = [['bg_0123abcd', 'tool', null], ['cron_job_1', 'cron', null],
      ['room_abc', 'gateway', null], ['api_0123', 'api', null], ['run_0123', 'local', 'kanban'], ['bg_pending', 'local', 'unknown']]
    await expect(findUnified([[local(1), 'local', 'cli'], ...others])).resolves.toMatchObject({ sessionId: local(1) })
    // A pane's own source with an id Harness cannot read is still refused, as before.
    await expect(findUnified([['run_0123', 'local', 'cli']])).rejects.toThrow('invalid conversation id')
  })
})

// Filesystem durability deadlines are exercised separately from these deterministic fixture reads.
vi.mock('node:perf_hooks', async original => ({ ...await original<object>(), performance: { now: () => 0 } }))
