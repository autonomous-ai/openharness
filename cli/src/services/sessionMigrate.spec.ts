import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentView } from '../core/api.js'
import { env } from '../config/env.js'
import { openTranscript, TranscriptRefused } from '../engines/kit/transcriptOpen.js'
import { probeEngines } from '../lib/engineProbe.js'
import { createSessionMigrate, productionMigrateDeps, type MigrateDeps } from './sessionMigrate.js'

vi.mock('../engines/kit/transcriptOpen.js', async (original) => {
  const actual = await original<typeof import('../engines/kit/transcriptOpen.js')>()
  return { ...actual, openTranscript: vi.fn(actual.openTranscript) }
})
vi.mock('../lib/engineProbe.js', () => ({ probeEngines: vi.fn(async (engines: string[]) => engines.map(engine => ({ engine, installed: true, signedIn: true }))) }))
vi.mock('../lib/loginShellEnv.js', async (original) => ({ ...await original<object>(), warmLoginShellEnvironment: vi.fn(async () => ({})) }))
const versionRun = vi.hoisted(() => ({ result: { code: 0, output: 'codex-cli 0.130.0\n' } as { code: number; output: string } | null }))
vi.mock('../lib/engineLaunch.js', () => ({ commandOutputInInteractiveShell: vi.fn(async () => versionRun.result) }))
/** Computers that do not answer, every folder on them as the folder check says (lib/folderCheck.ts), and every path
 *  stat'ed on the event loop: the rest is the real one. */
const dead = vi.hoisted(() => new Set<string>())
const statted = vi.hoisted((): string[] => [])
vi.mock('../lib/folderCheck.js', async (real) => {
  const actual = await real<typeof import('../lib/folderCheck.js')>()
  const answer = (check: (path: string) => Promise<'folder' | 'missing' | 'not-answering'>) =>
    async (path: string) => [...dead].some((host) => path.includes(host)) ? 'not-answering' as const : check(path)
  return { ...actual, checkFolder: answer(actual.checkFolder), checkFolderAgain: answer(actual.checkFolderAgain) }
})
vi.mock('node:fs', async (real) => {
  const actual = await real<typeof import('node:fs')>()
  return { ...actual, statSync: ((path: string, ...rest: never[]) => { statted.push(String(path)); return actual.statSync(path, ...rest) }) as typeof actual.statSync }
})

/**
 * `agent_session_migrate`: the owner's alone, checked before anything is read; the agent's own vouched transcript
 * converted and written where the other engine resumes it; a code, and nothing else of a failure, on the wire.
 */
const OWNER = { owner: true }
const NEW_ID = '0b5a3c1e-7d2f-4e8a-9c61-2f4d8b7a1e90'
const NOW = Date.parse('2026-11-19T10:00:00.000Z')
let dir: string, cwd: string, transcript: string, claudeProjects: string, codexHome: string

const claudeLines = (sessionId: string) => [
  { type: 'user', uuid: 'u1', parentUuid: null, sessionId, cwd: '/w', entrypoint: 'cli', timestamp: '2026-11-18T09:00:00.000Z', message: { role: 'user', content: 'hello' } },
  { type: 'assistant', uuid: 'u2', parentUuid: 'u1', sessionId, cwd: '/w', entrypoint: 'cli', timestamp: '2026-11-18T09:00:01.000Z', message: { role: 'assistant', content: [{ type: 'text', text: 'hi' }] } },
].map(line => JSON.stringify(line)).join('\n') + '\n'

const agent = (over: Partial<AgentView> = {}) => ({ agentId: 'a1', engine: 'claude', sessionId: 'c1', cwd, transcriptPath: transcript, ...over }) as AgentView

function deps(over: Partial<MigrateDeps> = {}, conversations: Partial<MigrateDeps['conversations']> = {}): MigrateDeps {
  return {
    conversations: { resolve: vi.fn(async () => agent()), findTranscript: vi.fn(async () => null), transcriptOk: vi.fn(async () => true), ...conversations },
    probe: vi.fn(async () => ({ installed: true, signedIn: true })),
    home: vi.fn(async (engine) => engine === 'claude' ? claudeProjects : codexHome),
    version: vi.fn(async (engine) => engine === 'claude' ? '2.1.200' : '0.130.0'),
    now: () => NOW, newId: () => NEW_ID,
    ...over,
  }
}
const ask = (d: MigrateDeps, payload: Record<string, unknown> = { agentId: 'a1', targetEngine: 'codex' }, asker = OWNER) => createSessionMigrate(d)(payload, asker)

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'session-migrate-'))
  cwd = join(dir, 'work'); mkdirSync(cwd)
  transcript = join(dir, 'source.jsonl'); writeFileSync(transcript, claudeLines('c1'))
  claudeProjects = join(dir, 'claude', 'projects'); codexHome = join(dir, 'codex')
})
afterEach(() => { rmSync(dir, { recursive: true, force: true }); vi.restoreAllMocks(); vi.unstubAllEnvs(); dead.clear(); statted.length = 0 })

describe('agent_session_migrate', () => {
  it('writes the conversation as a new Codex session in the home a new agent uses, and answers its id and folder', async () => {
    const logged = vi.spyOn(console, 'log').mockImplementation(() => {})
    const d = deps()
    expect(await ask(d, { agentId: 'a1', targetEngine: 'codex', cwd: '/elsewhere' })).toStrictEqual({ engine: 'codex', sessionId: NEW_ID, cwd })
    const day = join(codexHome, 'sessions', '2026', '11', String(new Date(NOW).getDate()).padStart(2, '0'))
    const [file] = readdirSync(day)
    expect(file).toMatch(new RegExp(`^rollout-.*-${NEW_ID}\\.jsonl$`))
    // The resuming Codex's own version: Harness reads it from `session_meta` alone, and an empty one locked the Model sheet.
    expect(JSON.parse(readFileSync(join(day, file!), 'utf8').split('\n')[0]!).payload).toMatchObject({ id: NEW_ID, cwd, source: 'cli', cli_version: '0.130.0' })
    expect(readFileSync(transcript, 'utf8')).toBe(claudeLines('c1'))
    expect(d.conversations.transcriptOk).toHaveBeenCalledWith('claude', transcript, null)
    expect(d.probe).toHaveBeenCalledWith('codex')
    expect(logged.mock.calls[0]![0]).toMatch(/^\[migrate\] claude → codex · \d+ bytes read · \d+ lines written · \d+ ms$/)
  })

  it('writes a Codex conversation into Claude Code\'s folder for its cwd, found by id when its bound path is not vouched', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const rollout = join(dir, 'rollout.jsonl')
    writeFileSync(rollout, [
      { timestamp: '2026-11-18T09:00:00.000Z', type: 'session_meta', payload: { id: 'x1', cwd: '/w', source: 'cli' } },
      { timestamp: '2026-11-18T09:00:01.000Z', type: 'event_msg', payload: { type: 'user_message', message: 'hey' } },
      { timestamp: '2026-11-18T09:00:01.000Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'hey' }] } },
      { timestamp: '2026-11-18T09:00:02.000Z', type: 'turn_context', payload: { turn_id: 't1', model: 'gpt-5.6-terra' } },
      { timestamp: '2026-11-18T09:00:02.000Z', type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'hi' }] } },
    ].map(line => JSON.stringify(line)).join('\n'))
    const transcriptOk = vi.fn(async (_engine: string, path: string) => path === rollout)
    const findTranscript = vi.fn(async () => rollout)
    const d = deps({}, { resolve: vi.fn(async () => agent({ engine: 'codex', sessionId: 'x1', transcriptPath: '/stale.jsonl', codexHome: '/profile' })), transcriptOk, findTranscript })
    expect(await ask(d, { agentId: 'a1', targetEngine: 'claude' })).toStrictEqual({ engine: 'claude', sessionId: NEW_ID, cwd })
    expect(findTranscript).toHaveBeenCalledWith('codex', 'x1', { codexHome: '/profile', transcriptPath: '/stale.jsonl' })
    expect(transcriptOk).toHaveBeenCalledWith('codex', rollout, '/profile')
    const folder = join(claudeProjects, cwd.replace(/[^a-zA-Z0-9]/g, '-'))
    expect(readdirSync(folder)).toEqual([`${NEW_ID}.jsonl`])
    // Codex's model is never the resumed Claude's (its chip read "Claude GPT-5.6 Terra"), the reply closes its turn
    // (without `end_turn` the resumed Claude said "Working…" for good), and the lines name Claude Code's version.
    const reply = readFileSync(join(folder, `${NEW_ID}.jsonl`), 'utf8').trim().split('\n').map(line => JSON.parse(line))
      .find(line => line.type === 'assistant')
    expect(reply.message.model).toBeUndefined()
    expect(reply.message.stop_reason).toBe('end_turn')
    expect(reply.version).toBe('2.1.200')
  })

  it('is the owner\'s alone, and checks the agent and the engine before anything is read', async () => {
    const d = deps()
    expect(await ask(d, { agentId: 'a1', targetEngine: 'codex' }, { owner: false })).toStrictEqual({ error: 'OWNER_REQUIRED' })
    for (const [payload, error] of [
      [{ targetEngine: 'codex' }, 'MISSING_AGENT_ID'], [{ agentId: '', targetEngine: 'codex' }, 'MISSING_AGENT_ID'],
      [{ agentId: 'x'.repeat(201), targetEngine: 'codex' }, 'MISSING_AGENT_ID'],
      [{ agentId: 'a1', targetEngine: 'opencode' }, 'BAD_ENGINE'], [{ agentId: 'a1', targetEngine: 7 }, 'BAD_ENGINE'],
    ] as const) expect(await ask(d, payload)).toStrictEqual({ error })
    expect(d.conversations.resolve).not.toHaveBeenCalled()
  })

  it('refuses an agent it cannot move, by code, logging the code alone', async () => {
    const logged = vi.spyOn(console, 'log').mockImplementation(() => {})
    const refused = async (row: AgentView | null, target = 'codex') =>
      (await ask(deps({}, { resolve: vi.fn(async () => row) }), { agentId: 'a1/../x', targetEngine: target })).error
    expect(await refused(null)).toBe('UNKNOWN_AGENT')
    expect(await refused(agent({ engine: 'opencode' }))).toBe('BAD_ENGINE')
    expect(await refused(agent(), 'claude')).toBe('BAD_ENGINE')
    expect(await refused(agent({ sessionId: '' }))).toBe('NO_SESSION')
    expect(await refused(agent({ identityHold: 'unverified' }))).toBe('NO_SESSION')
    expect(await refused(agent({ cwd: null }))).toBe('NO_SESSION')
    expect(await refused(agent({ cwd: 'relative' }))).toBe('NO_SESSION')
    expect(await refused(agent({ cwd: join(dir, 'gone') }))).toBe('NO_SESSION')
    expect(await refused(agent({ transcriptPath: '/p/s/subagents/agent-1.jsonl' }))).toBe('NO_SESSION')
    expect(logged.mock.calls.map(([line]) => line)).toContain('[migrate] a1____x refused · UNKNOWN_AGENT')
  })

  it('refuses an agent whose folder is on a computer that does not answer (Windows), with no call on it', async () => {
    // On Windows the service runs in the core's process, and a synchronous stat of a share whose computer does not
    // answer holds the whole core for 43 s, past its master's heartbeat.
    vi.spyOn(console, 'log').mockImplementation(() => {})
    dead.add('192.0.2.1')
    expect(await ask(deps({}, { resolve: vi.fn(async () => agent({ cwd: '//192.0.2.1/x/p' })) }))).toStrictEqual({ error: 'NO_SESSION' })
    expect(statted.filter((path) => path.includes('192.0.2.1'))).toEqual([])
  })

  // A conversation that went on in another home leaves its copy, under the same id, in the one it left.
  it('looks a lost transcript up in the home its row names', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const findTranscript = vi.fn<MigrateDeps['conversations']['findTranscript']>(async (_engine, _id, options) => {
      if (options.claudeHome !== '/b') throw new Error('more than one transcript matches')
      return transcript
    })
    const d = deps({}, { resolve: vi.fn(async () => agent({ claudeHome: '/b', transcriptPath: '/b/projects/-w/c1.jsonl' })), findTranscript,
      transcriptOk: vi.fn(async (_engine: string, path: string) => path === transcript) })
    expect(await ask(d)).not.toHaveProperty('error')
    expect(findTranscript).toHaveBeenCalledWith('claude', 'c1', { claudeHome: '/b', transcriptPath: '/b/projects/-w/c1.jsonl' })
  })

  it('reads only a transcript the core vouches for', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const unvouched = { transcriptOk: vi.fn(async () => false) }
    expect(await ask(deps({}, { ...unvouched, findTranscript: vi.fn(async () => null) }))).toStrictEqual({ error: 'NO_SESSION' })
    expect(await ask(deps({}, { ...unvouched, findTranscript: vi.fn(async () => transcript) }))).toStrictEqual({ error: 'NO_SESSION' })
    const subagent = deps({}, { resolve: vi.fn(async () => agent({ transcriptPath: null })), findTranscript: vi.fn(async () => '/p/s/subagents/agent-1.jsonl') })
    expect(await ask(subagent)).toStrictEqual({ error: 'NO_SESSION' })
    expect(subagent.conversations.transcriptOk).not.toHaveBeenCalled()
  })

  it('reads the agent\'s transcript through the one opener, and a refused one converts nothing', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const failed = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await ask(deps())).not.toHaveProperty('error')
    expect(openTranscript).toHaveBeenCalledWith(transcript)
    rmSync(codexHome, { recursive: true })
    vi.mocked(openTranscript).mockRejectedValueOnce(new TranscriptRefused('not-a-file'))
    expect(await ask(deps())).toStrictEqual({ error: 'CONVERT_FAILED' })
    expect(existsSync(codexHome)).toBe(false)
    expect(failed.mock.calls.join()).not.toContain(transcript)
  })

  it('needs the other engine installed here and not signed out', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    expect(await ask(deps({ probe: vi.fn(async () => ({ installed: false })) }))).toStrictEqual({ error: 'TARGET_UNAVAILABLE' })
    expect(await ask(deps({ probe: vi.fn(async () => ({ installed: true, signedIn: false })) }))).toStrictEqual({ error: 'TARGET_UNAVAILABLE' })
    expect(await ask(deps({ probe: vi.fn(async () => { throw new Error('spawn') }) }))).toStrictEqual({ error: 'TARGET_UNAVAILABLE' })
    // A CLI that cannot say is let through, as the New dialog lets it.
    expect(await ask(deps({ probe: vi.fn(async () => ({ installed: true, signedIn: null })) }))).toMatchObject({ engine: 'codex' })
  })

  it('answers CONVERT_FAILED for a transcript too long, empty, or a session already there, and says only the kind', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const failed = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await ask(deps({ maxBytes: 10 }))).toStrictEqual({ error: 'CONVERT_FAILED' })
    writeFileSync(transcript, '{"type":"summary","summary":"secret words"}\n')
    expect(await ask(deps())).toStrictEqual({ error: 'CONVERT_FAILED' })
    writeFileSync(transcript, claudeLines('c1'))
    const claudeTarget = deps({}, { resolve: vi.fn(async () => agent({ engine: 'codex' })) })
    writeFileSync(transcript, '{"timestamp":"2026-11-18T09:00:00.000Z","type":"session_meta","payload":{"id":"c1"}}\n'
      + '{"type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"x"}]}}\n')
    const folder = join(claudeProjects, cwd.replace(/[^a-zA-Z0-9]/g, '-'))
    mkdirSync(folder, { recursive: true }); writeFileSync(join(folder, `${NEW_ID}.jsonl`), 'theirs\n')
    expect(await ask(claudeTarget, { agentId: 'a1', targetEngine: 'claude' })).toStrictEqual({ error: 'CONVERT_FAILED' })
    expect(readFileSync(join(folder, `${NEW_ID}.jsonl`), 'utf8')).toBe('theirs\n')
    expect(failed.mock.calls.map(([line]) => line)).toEqual(['[migrate] a1 failed: ConvertError', '[migrate] a1 failed: EEXIST'])
  })

  it('gives up at its deadline and writes nothing after it', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    let release!: (row: AgentView) => void
    const resolve = vi.fn(() => new Promise<AgentView>(r => { release = r }))
    expect(await ask(deps({ deadlineMs: 5 }, { resolve }))).toStrictEqual({ error: 'TIMEOUT' })
    release(agent())
    await new Promise(r => setImmediate(r))
    expect(() => readdirSync(codexHome)).toThrow(/ENOENT/)
  })

  it('shares one conversion between a request and its retry', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const d = deps({ now: undefined, newId: undefined })
    const handler = createSessionMigrate(d)
    const [first, second] = await Promise.all([handler({ agentId: 'a1', targetEngine: 'codex' }, OWNER), handler({ agentId: 'a1', targetEngine: 'codex' }, OWNER)])
    expect(second).toBe(first)
    expect(first).toMatchObject({ engine: 'codex', sessionId: expect.stringMatching(/^[0-9a-f-]{36}$/) })
    expect(d.conversations.resolve).toHaveBeenCalledTimes(1)
  })
})

describe('the production facts', () => {
  it('probes with the New dialog\'s probe and writes where a launch made now looks', async () => {
    const d = productionMigrateDeps(deps().conversations)
    expect(await d.probe('codex')).toEqual({ engine: 'codex', installed: true, signedIn: true })
    vi.stubEnv('CODEX_HOME', '')
    vi.stubEnv('CLAUDE_CONFIG_DIR', '')
    expect(await d.home('codex')).toBe(env.CODEX_HOME)
    expect(await d.home('claude')).toBe(env.CLAUDE_PROJECTS_DIR)
    vi.stubEnv('CLAUDE_CONFIG_DIR', join(dir, 'moved'))
    expect(await d.home('claude')).toBe(join(dir, 'moved', 'projects'))
  })

  it('hands the probe\'s status read the count of a run Harness ended (#5995)', async () => {
    const ended = vi.fn()
    await productionMigrateDeps(deps().conversations, ended).probe('codex')
    expect(probeEngines).toHaveBeenLastCalledWith(['codex'], { accounts: true, statusEndedByHarness: ended })
  })

  it('converts all the same when the engine names no version', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    for (const version of [vi.fn(async () => null), vi.fn(async () => { throw new Error('spawn') })]) {
      rmSync(codexHome, { recursive: true, force: true })
      expect(await ask(deps({ version }), { agentId: 'a1', targetEngine: 'codex' })).toMatchObject({ engine: 'codex' })
    }
  })

  it('names the version the engine says, or none when it does not answer with one', async () => {
    const d = productionMigrateDeps(deps().conversations)
    expect(await d.version('codex')).toBe('0.130.0')
    versionRun.result = { code: 0, output: '2.1.200 (Claude Code)\n' }
    expect(await d.version('claude')).toBe('2.1.200')
    for (const result of [null, { code: 1, output: '2.1.200' }, { code: 0, output: 'no version' }]) {
      versionRun.result = result
      expect(await d.version('claude')).toBeNull()
    }
  })
})
