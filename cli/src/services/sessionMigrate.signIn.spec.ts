/**
 * `agent_session_migrate` asks the target whether it is signed in, as on Windows, where the environment can spell the search
 * path `Path`: one that is signed out is refused there too. The probe is the product's own, down to the process it starts:
 * a fake, a Node script in a throwaway folder that is the whole search path and ends by itself. sessionMigrate.spec.ts, which
 * stands in for the probe, has the rest.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentView } from '../core/api.js'
import type { MigrateEngine } from '../engines/migrate/session.js'
import type { EngineStart } from '../lib/engineProcess.js'
import { writeExecutable } from '../testing/executableFixture.js'
import { alive } from '../testing/spawnedRuns.js'
import { createSessionMigrate, productionMigrateDeps } from './sessionMigrate.js'

// A person's own engine is named by neither. Empty, so no file of Harness's environment fills them as a module loads it.
vi.hoisted(() => { process.env.CLAUDE_PATH = process.env.CODEX_PATH = '' })

vi.mock('../lib/engineProcess.js', async (load) => {
  const real = await load<typeof import('../lib/engineProcess.js')>()
  return { ...real, startEngine: (start: EngineStart) => real.startEngine({ ...start, platform: 'win32' }) }
})
// On Windows this look reads the environment in any spelling, and no shell is asked for the version.
vi.mock('../lib/engineLaunch.js', () => ({ commandAvailableInInteractiveShell: async () => true, commandOutputInInteractiveShell: async () => null }))
vi.mock('../lib/loginShellEnv.js', async (load) => ({ ...await load<object>(), warmLoginShellEnvironment: async () => ({}) }))

const NEW_ID = '0b5a3c1e-7d2f-4e8a-9c61-2f4d8b7a1e90'
/** A search path in the other spelling, and what answers the ask without the engine (lib/engineAccount.ts). */
const UNSET = ['PATH', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX']
/** Taken before the clock is faked. */
const realTimeout = setTimeout, realNow = performance.now.bind(performance)

const TRANSCRIPTS: Record<MigrateEngine, readonly unknown[]> = {
  claude: [
    { type: 'user', uuid: 'u1', parentUuid: null, sessionId: 's1', cwd: '/w', entrypoint: 'cli', timestamp: '2026-11-18T09:00:00.000Z', message: { role: 'user', content: 'hello' } },
    { type: 'assistant', uuid: 'u2', parentUuid: 'u1', sessionId: 's1', cwd: '/w', entrypoint: 'cli', timestamp: '2026-11-18T09:00:01.000Z', message: { role: 'assistant', content: [{ type: 'text', text: 'hi' }] } },
  ],
  codex: [
    { timestamp: '2026-11-18T09:00:00.000Z', type: 'session_meta', payload: { id: 's1', cwd: '/w', source: 'cli' } },
    { timestamp: '2026-11-18T09:00:01.000Z', type: 'event_msg', payload: { type: 'user_message', message: 'hello' } },
    { timestamp: '2026-11-18T09:00:01.000Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'hello' }] } },
    { timestamp: '2026-11-18T09:00:02.000Z', type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'hi' }] } },
  ],
}

describe.skipIf(process.platform === 'win32')('where the environment spells it Path, as Windows does', () => {
  let dir = '', cwd = ''
  const asked = () => existsSync(join(dir, 'asked'))
  const soon = async (check: () => void): Promise<void> => {
    for (const until = realNow() + 20_000; ;) {
      try { return check() } catch (error) { if (realNow() > until) throw error }
      await new Promise((resolve) => { realTimeout(resolve, 20) })
    }
  }
  /** Moves a conversation of the other engine to [target], whose command is there and says whether it is [signedIn]. */
  function migrate(target: MigrateEngine, signedIn: boolean): Promise<Record<string, unknown>> {
    const prints = target === 'claude' ? JSON.stringify({ loggedIn: signedIn }) : ''
    writeExecutable(join(dir, `${target}.exe`), `#!${process.execPath}
const { writeFileSync, writeSync } = require('node:fs')
writeFileSync(${JSON.stringify(join(dir, 'asked'))}, String(process.pid))
const prints = ${JSON.stringify(prints)}
if (prints) writeSync(1, prints)
process.exit(${signedIn ? 0 : 1})
`)
    const engine = target === 'claude' ? 'codex' : 'claude'
    const transcript = join(dir, 'source.jsonl')
    writeFileSync(transcript, TRANSCRIPTS[engine].map((line) => `${JSON.stringify(line)}\n`).join(''))
    const conversations = {
      resolve: async () => ({ agentId: 'a1', engine, sessionId: 's1', cwd, transcriptPath: transcript }) as AgentView,
      findTranscript: async () => null,
      transcriptOk: async () => true,
    }
    const deps = { ...productionMigrateDeps(conversations), home: async () => join(dir, 'home'), version: async () => null, newId: () => NEW_ID }
    return createSessionMigrate(deps)({ agentId: 'a1', targetEngine: target }, { owner: true })
  }

  beforeEach(() => {
    dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'session-migrate-')))
    cwd = join(dir, 'work')
    mkdirSync(cwd)
    // So no slow computer reaches the status' 5 s.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    vi.spyOn(console, 'log').mockImplementation(() => {})
    for (const name of UNSET) vi.stubEnv(name, undefined)
    vi.stubEnv('Path', dir)
  })
  afterEach(async () => {
    vi.restoreAllMocks()
    vi.useRealTimers()
    vi.unstubAllEnvs()
    if (asked()) {
      const pid = Number(readFileSync(join(dir, 'asked'), 'utf8'))
      await soon(() => expect(alive(pid)).toBe(false))
    }
    rmSync(dir, { recursive: true, force: true })
  })

  it.each<MigrateEngine>(['claude', 'codex'])('does not refuse a %s that is signed in', async (target) => {
    expect(await migrate(target, true)).toEqual({ engine: target, sessionId: NEW_ID, cwd })
    expect(asked()).toBe(true)
  })

  it.each<MigrateEngine>(['claude', 'codex'])('refuses a %s that is signed out', async (target) => {
    expect(await migrate(target, false)).toEqual({ error: 'TARGET_UNAVAILABLE' })
    expect(asked()).toBe(true)
    expect(existsSync(join(dir, 'home'))).toBe(false)
  })
})
