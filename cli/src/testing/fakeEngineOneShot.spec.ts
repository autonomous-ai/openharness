import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

// A person's own engine is named by neither, and no file of Harness's environment fills them as a module loads it.
vi.hoisted(() => { process.env.HARNESS_ENV_FILE = process.env.DOTENV_CONFIG_PATH = process.env.CLAUDE_PATH = process.env.CODEX_PATH = '' })

// The end-to-end harness is outside tsconfig's rootDir (src), so it is loaded untyped, as fakeCodexAppServer.spec.ts
// loads it.
const { fakeEngineShim } = await import('../../e2e/harness/daemon.js' as string) as {
  fakeEngineShim: (name: 'claude' | 'codex', config: Record<string, unknown>) => string
}

let root = ''
let child: ChildProcessWithoutNullStreams | undefined

afterEach(() => {
  try { if (child?.pid) process.kill(-child.pid, 'SIGKILL') } catch { /* already gone */ }
  child = undefined
  rmSync(root, { recursive: true, force: true })
})

describe('the fake engines as one-shots', () => {
  it.each([
    ['claude', ['--print', '--verbose', '--input-format', 'stream-json', '--output-format', 'stream-json'], 0],
    ['codex', ['exec', '--json', '-'], 1],
  ] as const)('%s %j answers nothing and ends when its stdin ends', async (engine, args, exits) => {
    root = mkdtempSync(join(tmpdir(), 'fake-engine-one-shot-'))
    mkdirSync(join(root, 'bin'))
    const bin = join(root, 'bin', engine)
    writeFileSync(bin, fakeEngineShim(engine, {
      port: 1, dataDir: join(root, 'data'), claudeProjectsDir: join(root, 'claude'), codexHome: join(root, 'codex'), root, hookLog: join(root, 'hooks.log'),
    }), { mode: 0o755 })
    // Its home is the root: a launch finds its settings there, so one taken for a launch runs on and is seen.
    const started = spawn(bin, [...args], {
      stdio: ['pipe', 'pipe', 'pipe'], detached: true, env: { ...process.env, HOME: root, USERPROFILE: root, PATH: join(root, 'bin') },
    })
    child = started
    let out = ''
    let err = ''
    started.stdout.on('data', (chunk: Buffer) => { out += chunk.toString() })
    started.stderr.on('data', (chunk: Buffer) => { err += chunk.toString() })
    const ended = new Promise<number | null>((done) => started.on('close', (code) => done(code)))
    started.stdin.write('{"type":"user","message":{"role":"user","content":"p"}}\n')
    started.stdin.end()
    let timer: NodeJS.Timeout | undefined
    const code = await Promise.race([ended, new Promise<'still running'>((done) => { timer = setTimeout(() => done('still running'), 10_000) })])
    clearTimeout(timer)
    // Ended, and with it all it started: its group's number may be another's by the cleanup.
    if (code !== 'still running') child = undefined
    // A one-shot is no launch: the tests that read launch-argv see agents only, and no hook runs.
    expect({ code, out, err, launched: existsSync(join(root, 'launch-argv')), hooked: existsSync(join(root, 'hooks.log')) })
      .toEqual({ code: exits, out: '', err: '', launched: false, hooked: false })
  }, 20_000)
})
