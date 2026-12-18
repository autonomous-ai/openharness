import { type ChildProcess, spawn } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The end-to-end harness is outside tsconfig's rootDir (src), so it is loaded untyped, as fakeEngineUntil.spec.ts
// loads it.
const { fakeEngineShim } = await import('../../e2e/harness/daemon.js' as string) as {
  fakeEngineShim: (name: 'claude' | 'codex', config: Record<string, unknown>) => string
}

const FIRST = 'first@example.invalid'
const SECOND = 'second@example.invalid'
const THIRD = 'third@example.invalid'
const SCREEN = 'This session belongs to another account'
const SKIP = { CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG: '1' }
const WAIT = { timeout: 20_000, interval: 20 }

let root = ''
let engines: ChildProcess[] = []

beforeEach(() => { root = realpathSync(mkdtempSync(join(tmpdir(), 'fake-accounts-'))) })

afterEach(() => {
  // Each in its own process group: the npm Codex wrapper's engine child goes with it.
  for (const engine of engines) try { if (engine.pid) process.kill(-engine.pid, 'SIGKILL') } catch { /* already gone */ }
  engines = []
  rmSync(root, { recursive: true, force: true })
})

/** A made-up home in the test's root, with [account] signed in there. */
function home(name: string, account?: string): string {
  const dir = join(root, name)
  mkdirSync(dir)
  if (account) writeFileSync(join(dir, 'fake-account.json'), JSON.stringify({ email: account }))
  return dir
}

interface Started {
  output(): string
  type(keys: string): void
  /** Until it is up: the id of its conversation. */
  session(): Promise<string>
  /** Until it drew the account screen. */
  asked(): Promise<void>
  /** Until it ended: its exit code. */
  ended(): Promise<number | null>
}

/** The fake engine run directly in [dir] as its home, with nothing else of this machine's. */
function start(name: 'claude' | 'codex', dir: string, args: string[] = [], env: Record<string, string> = {}): Started {
  const bin = join(root, 'bin', name)
  mkdirSync(dirname(bin), { recursive: true })
  writeFileSync(bin, fakeEngineShim(name, {
    port: 1, dataDir: join(root, 'data'), claudeProjectsDir: join(root, '.claude', 'projects'), codexHome: join(root, '.codex'), root,
    hookLog: join(root, 'hooks.log'),
  }), { mode: 0o755 })
  const engine = spawn(bin, args, {
    cwd: root, detached: true, stdio: ['pipe', 'pipe', 'pipe'],
    env: { PATH: process.env.PATH, HOME: root, [name === 'claude' ? 'CLAUDE_CONFIG_DIR' : 'CODEX_HOME']: dir, ...env },
  })
  engines.push(engine)
  let output = ''
  let code: number | null | undefined
  engine.stdout!.on('data', (chunk: Buffer) => { output += chunk.toString() })
  engine.stderr!.on('data', (chunk: Buffer) => { output += chunk.toString() })
  engine.on('close', (exit) => { code = exit })
  return {
    output: () => output,
    type: (keys) => { engine.stdin!.write(keys) },
    session: () => vi.waitFor(() => {
      const id = /^ {2}session (\S+)/m.exec(output)?.[1]
      if (!id) throw new Error(`no session yet: ${output}`)
      return id
    }, WAIT),
    asked: () => vi.waitFor(() => { expect(output).toContain('enter to confirm · esc to exit') }, WAIT),
    ended: () => vi.waitFor(() => {
      if (code === undefined) throw new Error(`still running: ${output}`)
      return code
    }, WAIT),
  }
}

const conversations = (dir: string): string => join(dir, 'projects', root.replace(/[^a-zA-Z0-9]/g, '-'))
const transcript = (dir: string, id: string): string => join(conversations(dir), `${id}.jsonl`)
/** The accounts a conversation's transcript names as its owner. */
const owners = (dir: string, id: string): unknown[] => readFileSync(transcript(dir, id), 'utf8').split('\n').filter(Boolean)
  .map((line) => JSON.parse(line) as Record<string, unknown>).filter((record) => record.type === 'fake-owner').map((record) => record.account)
/** A conversation's file copied from one home to another, as a move does. */
function carry(from: string, to: string, id: string): void {
  mkdirSync(conversations(to), { recursive: true })
  copyFileSync(transcript(from, id), transcript(to, id))
}

/** A conversation begun under the first account, and its copy in a home where the second is signed in. */
async function moved(): Promise<{ a: string; b: string; id: string }> {
  const a = home('a', FIRST)
  const b = home('b', SECOND)
  const id = await start('claude', a).session()
  carry(a, b, id)
  return { a, b, id }
}

describe('the fake Claude Code\'s `fake-account.json`', () => {
  it('names who is signed in as the owner of a conversation begun there', async () => {
    const a = home('a', FIRST)
    const id = await start('claude', a).session()
    expect(owners(a, id)).toEqual([FIRST])
  }, 30_000)

  it('asks nothing when its own account resumes a conversation', async () => {
    const a = home('a', FIRST)
    const id = await start('claude', a).session()
    const again = start('claude', a, ['--resume', id])
    expect(await again.session()).toBe(id)
    expect(again.output()).not.toContain(SCREEN)
    expect(owners(a, id)).toEqual([FIRST])
  }, 30_000)

  it.each([['Enter on its first row', '\r'], ['Esc', '\x1b']])('draws the account screen at a resume under another account, and ends on %s', async (_, key) => {
    const { b, id } = await moved()
    const resumed = start('claude', b, ['--resume', id])
    await resumed.asked()
    expect(resumed.output()).toContain(SCREEN)
    expect(resumed.output()).toContain(`Started as ${FIRST}`)
    expect(resumed.output()).toContain(`Logged in as ${SECOND}`)
    resumed.type(key)
    expect(await resumed.ended()).toBe(0)
    // It asked before the conversation was opened.
    expect(resumed.output()).not.toContain(`session ${id}`)
    expect(owners(b, id)).toEqual([FIRST])
  }, 30_000)

  it('skips the screen with CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG=1, and the owner stays the first account', async () => {
    const { b, id } = await moved()
    const resumed = start('claude', b, ['--resume', id], SKIP)
    expect(await resumed.session()).toBe(id)
    expect(resumed.output()).not.toContain(SCREEN)
    expect(owners(b, id)).toEqual([FIRST])
    // So the next resume without it asks.
    await start('claude', b, ['--resume', id]).asked()
  }, 40_000)

  it('names the first account in a fork, and in a fork of that fork', async () => {
    const { b, id } = await moved()
    const fork = await start('claude', b, ['--resume', id, '--fork-session'], SKIP).session()
    expect(fork).not.toBe(id)
    expect(owners(b, fork)).toEqual([FIRST])
    const second = await start('claude', b, ['--resume', fork, '--fork-session'], SKIP).session()
    expect(owners(b, second)).toEqual([FIRST])
    // A fork of it without the setting asks, as a resume does.
    await start('claude', b, ['--resume', fork, '--fork-session']).asked()
  }, 60_000)

  it('names who is signed in as the owner of a `!clear`\'s conversation', async () => {
    const { b, id } = await moved()
    const resumed = start('claude', b, ['--resume', id], SKIP)
    await resumed.session()
    resumed.type('!clear\r')
    const cleared = await vi.waitFor(() => {
      const found = readdirSync(conversations(b)).map((file) => file.replace(/\.jsonl$/, '')).find((name) => name !== id)
      if (!found || !owners(b, found).length) throw new Error('no new conversation yet')
      return found
    }, WAIT)
    expect(owners(b, cleared)).toEqual([SECOND])
  }, 30_000)

  it('reads who is signed in at each start', async () => {
    const a = home('a', FIRST)
    const id = await start('claude', a).session()
    writeFileSync(join(a, 'fake-account.json'), JSON.stringify({ email: THIRD }))
    const resumed = start('claude', a, ['--resume', id])
    await resumed.asked()
    expect(resumed.output()).toContain(`Logged in as ${THIRD}`)
  }, 30_000)
})

describe.each(['claude', 'codex'] as const)('the fake %s\'s `refuse-resume`', (name) => {
  const resume = (id: string): string[] => name === 'claude' ? ['--resume', id] : ['resume', id]

  it('ends a resume at once, and starts a new conversation as ever', async () => {
    const dir = home('a')
    const id = await start(name, dir).session()
    writeFileSync(join(dir, 'refuse-resume'), '')
    const refused = start(name, dir, resume(id))
    expect(await refused.ended()).toBe(1)
    expect(refused.output()).toContain(`cannot resume ${id}`)
    expect(refused.output()).not.toContain(`session ${id}`)
    expect(await start(name, dir).session()).not.toBe(id)
  }, 40_000)
})

describe.each(['claude', 'codex'] as const)('the fake %s\'s `!resume`', (name) => {
  const file = (dir: string, id: string): string => name === 'claude' ? transcript(dir, id)
    : join(dir, 'sessions', '2026', '10', '03', `rollout-2026-10-03T00-00-00-${id}.jsonl`)

  it('leaves its conversation for another of its home, and writes on in that one', async () => {
    const dir = home('a')
    const first = await start(name, dir).session()
    const engine = start(name, dir)
    const second = await engine.session()
    const left = readFileSync(file(dir, second), 'utf8')
    engine.type(`!resume ${first}\r`)
    await vi.waitFor(() => { expect(engine.output()).toContain(`(resumed ${first})`) }, WAIT)
    engine.type('after the resume\r')
    await vi.waitFor(() => { expect(readFileSync(file(dir, first), 'utf8')).toContain('after the resume') }, WAIT)
    expect(readFileSync(file(dir, second), 'utf8')).toBe(left)
  }, 30_000)

  it('stays in its conversation when its home has no other by that id', async () => {
    const dir = home('a')
    const engine = start(name, dir)
    const id = await engine.session()
    const unknown = '00000000-0000-4000-8000-000000000000'
    engine.type(`!resume ${unknown}\r`)
    await vi.waitFor(() => { expect(engine.output()).toContain(`(no conversation ${unknown})`) }, WAIT)
    expect(existsSync(file(dir, unknown))).toBe(false)
    engine.type('still here\r')
    await vi.waitFor(() => { expect(readFileSync(file(dir, id), 'utf8')).toContain('still here') }, WAIT)
  }, 30_000)
})

describe('the fake Codex in a home named through a link', () => {
  it('names its rollout by the home\'s real path, as Codex does', async () => {
    const dir = home('a')
    const link = join(root, 'link')
    symlinkSync(dir, link)
    const note = join(root, 'announced')
    writeFileSync(join(dir, 'hooks.json'), JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command: `cat > '${note}.tmp' && mv '${note}.tmp' '${note}'` }] }] } }))
    const id = await start('codex', link).session()
    const said = await vi.waitFor(() => JSON.parse(readFileSync(note, 'utf8')) as Record<string, unknown>, WAIT)
    expect(said.session_id).toBe(id)
    expect(String(said.transcript_path).startsWith(`${dir}/`)).toBe(true)
  }, 30_000)
})

describe.each(['claude', 'codex'] as const)('the fake %s in a home with neither file', (name) => {
  it('names no owner, asks nothing and resumes', async () => {
    const dir = home('a')
    const id = await start(name, dir).session()
    const resumed = start(name, dir, name === 'claude' ? ['--resume', id] : ['resume', id])
    expect(await resumed.session()).toBe(id)
    expect(resumed.output()).not.toContain(SCREEN)
    if (name === 'claude') expect(readFileSync(transcript(dir, id), 'utf8')).toBe('')
  }, 30_000)
})
