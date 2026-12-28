/**
 * A program-owned harness on the real daemon (#4393), signed out as a lamp ships: the program starts it with its
 * token, and every reply it types is answered `taken` once the engine has started that turn, task after task in one
 * session. The fake engines answer by echoing (harness/fakeEngine.mjs).
 */
import { spawn } from 'node:child_process'
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, onTestFailed } from 'vitest'
import { CLI_ROOT, IsolatedDaemon, until } from './harness/daemon.js'
import { launchesOf } from './harness/movedHomes.js'

function harness(d: IsolatedDaemon, args: string[]): Promise<{ code: number; out: string; err: string }> {
  return new Promise((done) => {
    const child = spawn(process.execPath, ['--import', 'tsx', 'src/cli.ts', ...args], {
      cwd: CLI_ROOT, env: { ...d.env, TMUX_PANE: '' }, stdio: ['ignore', 'pipe', 'pipe'],
    })
    let out = '', err = ''
    child.stdout.on('data', (chunk) => { out += chunk })
    child.stderr.on('data', (chunk) => { err += chunk })
    child.on('close', (code) => done({ code: code ?? -1, out, err }))
  })
}

describe('a program-owned harness, end to end', () => {
  let daemon: IsolatedDaemon | undefined
  afterEach(async () => { await daemon?.close(); daemon = undefined })

  it('new and ensure pass one qualified Codex model and keep the configured provider and default', async () => {
    const d = await IsolatedDaemon.create()
    daemon = d
    const config = join(d.engineConfig.codexHome, 'config.toml')
    const defaults = 'model_provider = "local"\nmodel = "saved-model"\n'
    writeFileSync(config, defaults)
    const token = join(d.root, 'program-token')
    writeFileSync(token, 'k'.repeat(48), { mode: 0o600 })
    await d.start()

    const launch = async (verb: 'new' | 'ensure', name: string, ...flags: string[]) => {
      const dir = join(d.projectsDir, name)
      mkdirSync(dir)
      const before = launchesOf(d).length
      const { code, out, err } = await harness(d, [verb, 'codex', ...flags, dir, '--name', name, '--json'])
      expect(code, out + err).toBe(0)
      if (verb === 'ensure') expect(JSON.parse(out).result).toBe('new')
      const started = await until(`Codex to record ${name}'s arguments`, () => launchesOf(d)[before], 60_000)
      expect(started.engine).toBe('codex')
      return started.args
    }

    const model = 'qwen/qwen4-35b-a3b'
    const chosen = await launch('new', 'chosen', '--model', model)
    const ensured = await launch('ensure', 'kept', '--model', model, '--program-token-file', token)
    const plain = await launch('new', 'plain')
    // Fresh sessions take their provider from config.toml. Only the requested model should differ.
    expect(plain.filter((arg) => arg === model || /^(?:--model|-m|model(?:_providers?)?)\b/.test(arg))).toEqual([])
    expect(chosen).toEqual([...plain, '--model', model])
    expect(ensured).toEqual(chosen)
    expect(readFileSync(config, 'utf8')).toContain(defaults)
  }, 240_000)

  it('signed out, ten replies in a row into one session are each answered taken', async () => {
    const d = await IsolatedDaemon.create()
    daemon = d
    onTestFailed(() => { console.log(`---- daemon log\n${d.log().split('\n').slice(-250).join('\n')}`) })
    await d.start()
    const dir = join(d.projectsDir, 'lamp')
    mkdirSync(dir, { recursive: true })
    const token = join(d.root, 'lamp-token')
    writeFileSync(token, `${'k'.repeat(48)}\n`)
    chmodSync(token, 0o600)
    const run = (...args: string[]) => harness(d, args)

    const started = await run('new', 'claude', dir, '--name', 'lamp', '--program-token-file', token, '--json')
    expect(started.code, started.out + started.err).toBe(0)
    for (let i = 1; i <= 10; i++) {
      const replied = await run('reply', 'lamp', '--program-token-file', token, '--timeout', '60s', '--json', '--', `task number ${i}`)
      expect(replied.code, `reply ${i}: ${replied.out}${replied.err}`).toBe(0)
      const taken = JSON.parse(replied.out)
      expect(taken.state).toBe('taken')
      const waited = await run('wait', 'lamp', '--program-token-file', token, '--after', taken.inputId, '--timeout', '2m', '--json')
      expect(waited.code, `wait ${i}: ${waited.out}${waited.err}`).toBe(0)
    }
  }, 600_000)
})
