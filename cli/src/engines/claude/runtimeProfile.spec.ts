import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { env } from '../../config/env.js'
import type { RuntimeSession } from '../facets/runtime.js'
import { runtime } from './runtimeProfile.js'

/** Folders the folder check says do not answer (lib/folderCheck.ts), folders it remembers not answering that answer a
 *  call again, and every file read: the rest is the real one. */
const dead = vi.hoisted(() => new Set<string>())
const quiet = vi.hoisted(() => new Set<string>())
const read = vi.hoisted((): string[] => [])
vi.mock('../../lib/folderCheck.js', async (real) => {
  const actual = await real<typeof import('../../lib/folderCheck.js')>()
  return {
    ...actual,
    checkFolder: async (path: string) => dead.has(path) || quiet.has(path) ? 'not-answering' as const : actual.checkFolder(path),
    checkFolderAgain: async (path: string) => dead.has(path) ? 'not-answering' as const : actual.checkFolderAgain(path),
  }
})
// Claude Code itself is never asked here: its list is lists.spec.ts's.
vi.mock('./lists.js', () => ({ listClaudeModels: async () => null }))
vi.mock('node:fs/promises', async (real) => {
  const actual = await real<typeof import('node:fs/promises')>()
  return { ...actual, readFile: (path: string, ...rest: never[]) => { read.push(String(path)); return actual.readFile(path, ...rest) } }
})

describe('Claude Code\'s configured effort', () => {
  it('reads no settings of a folder on a computer that does not answer (Windows)', async () => {
    // Read at every Claude Code transcript's attach, from the start's on: on Windows in the core's process, where a read
    // of a share whose computer does not answer holds a pool thread for 43 s (lib/folderCheck.ts).
    dead.add('//192.0.2.1/x/p')
    const session = {
      agentId: 'a1', sessionId: 's1', engine: 'claude', model: null, cliVersion: '2.1.212', cwd: '//192.0.2.1/x/p',
      transcriptPath: join(env.CLAUDE_PROJECTS_DIR, 'p', 's1.jsonl'),
    } as RuntimeSession
    expect(await runtime.configuredEffort!(session)).toBe('auto')
    expect(read.filter((path) => path.includes('192.0.2.1'))).toEqual([])
    expect(read).toContain(join(dirname(env.CLAUDE_PROJECTS_DIR), 'settings.json'))
  })
})

describe('the models Claude Code\'s picker offers', () => {
  it('reads the project\'s settings in a folder whose computer answers again while it is remembered not to (Windows)', async () => {
    // The picker is a person's: asked with a call, never from the 1 to 15 minutes a computer that did not answer is
    // remembered (lib/folderCheck.ts `again`), as it may answer again within them.
    const cwd = mkdtempSync(join(tmpdir(), 'claude-picker-'))
    try {
      mkdirSync(join(cwd, '.claude'))
      writeFileSync(join(cwd, '.claude', 'settings.json'), JSON.stringify({ availableModels: ['sonnet'] }))
      quiet.add(cwd)
      const session = {
        agentId: 'a1', sessionId: 's1', engine: 'claude', model: null, cliVersion: '2.1.212', cwd,
        transcriptPath: join(env.CLAUDE_PROJECTS_DIR, 'p', 's1.jsonl'),
      } as RuntimeSession
      await runtime.models(session, undefined)
      expect(read).toContain(join(cwd, '.claude', 'settings.json'))
    } finally {
      quiet.clear()
      rmSync(cwd, { recursive: true, force: true })
    }
  })
})

// #6412: only what the command itself wrote is a change. The records are Claude Code 2.1.358's, cut to what tells them apart.
describe('the words of a change, in any other text', () => {
  const EFFORT = 'Set effort level to max (this session only): Maximum capability'
  const MODEL = 'Set model to `Sonnet 5.6` and saved as your default for new sessions'
  const AUTO = 'Effort level set to auto'
  const printed = (words: string) => `<local-command-stdout>${words}</local-command-stdout>`
  const own = (words: string, more: object = {}) => ({ type: 'user', isSidechain: false, rowSource: 'local', version: '2.1.358',
    message: { role: 'user', content: printed(words) }, ...more })
  const prompt = (content: string) => ({ type: 'user', isSidechain: false, version: '2.1.358', promptSource: 'typed', turnOrigin: 'human',
    origin: { kind: 'human' }, message: { role: 'user', content } })
  const answer = (said: string) => ({ type: 'assistant', isSidechain: false, version: '2.1.358', effort: 'high',
    message: { role: 'assistant', model: 'claude-opus-5-6', content: [{ type: 'text', text: said }] } })
  const result = (content: string) => ({ type: 'user', isSidechain: false, version: '2.1.358',
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content }] } })
  const ANSWERED = { version: '2.1.358', model: 'claude-opus-5-6', setModel: false, nextModel: null, effort: null, ran: 'high', ultra: null, prompt: false, aside: false, at: null }
  const NOTHING = { version: '2.1.358', model: null, setModel: false, nextModel: null, effort: null, ran: null, ultra: null, prompt: false, aside: false, at: null }

  it('count from the command itself', () => {
    expect(runtime.decode(own(EFFORT))).toMatchObject({ effort: 'max', setModel: false })
    expect(runtime.decode(own(MODEL))).toMatchObject({ setModel: true, nextModel: 'claude-sonnet-5-6', effort: null })
    expect(runtime.decode(own(AUTO))).toMatchObject({ effort: 'auto' })
    // Claude Code before it wrote them as prompts of its own.
    expect(runtime.decode({ type: 'system', subtype: 'local_command', content: printed(EFFORT) })).toMatchObject({ effort: 'max' })
    // Its other lines there can hold what a hook or a server said.
    for (const subtype of ['informational', undefined]) expect(runtime.decode({ type: 'system', subtype, content: printed(EFFORT) })).toBeNull()
  })

  it.each([['an effort', EFFORT], ['a model', MODEL], ['auto', AUTO], ['an effort as its record holds it', printed(EFFORT)],
    ['a model as its record holds it', printed(MODEL)]])('change nothing in a prompt, an answer, a tool\'s result or a subagent\'s record: %s', (_, words) => {
    expect(runtime.decode(prompt(words)), 'a prompt').toEqual({ ...NOTHING, prompt: true })
    expect(runtime.decode(prompt(`Why does it say\n${words}\nhere?`)), 'inside a prompt').toEqual({ ...NOTHING, prompt: true })
    expect(runtime.decode(answer(words)), 'an answer').toEqual(ANSWERED)
    expect(runtime.decode(result(words)), 'a result').toEqual(NOTHING)
    expect(runtime.decode({ ...result(words), toolUseResult: words, content: words }), 'a result kept twice').toEqual(NOTHING)
    if (!words.startsWith('<')) expect(runtime.decode(own(words, { isSidechain: true })), 'a subagent\'s').toEqual(NOTHING)
  })

  it('change nothing later in what another command printed', () => {
    for (const words of [EFFORT, MODEL, AUTO]) expect(runtime.decode(own(`Copied:\n${words}`)), words).toEqual(NOTHING)
  })
})

describe('the model a /model reply names', () => {
  // Claude Code 2.1.357's own lines (the #6038 kit, on the stubs): it quotes the model's name in backticks.
  const reply = (stdout: string) => ({ type: 'user', isSidechain: false,
    message: { role: 'user', content: `<local-command-stdout>${stdout}</local-command-stdout>` } })
  const session = { agentId: 'a1', sessionId: 's1', engine: 'claude', model: null, cliVersion: '2.1.357' } as RuntimeSession
  const blank = () => ({ model: 'claude-opus-5-6', effort: 'xhigh', mode: 'unknown' as const, cliVersion: null, observedAt: null })

  it.each([
    ['Set model to `Sonnet 5.6` and saved as your default for new sessions', 'claude-sonnet-5-6'],
    ['Set model to `Opus 5.6` and saved as your default for new sessions with `high` effort', 'claude-opus-5-6'],
    ['Set model to `Sonnet 5.6` for this session only with `medium` effort', 'claude-sonnet-5-6'],
    ['Set model to `Sonnet 5.6` for this session only', 'claude-sonnet-5-6'],
    ['Set model to `Haiku 5.5` and saved as your default for new sessions', 'claude-haiku-5-5'],
  ])('reads it between 2.1.357\'s backticks: %s', (stdout, model) => {
    expect(runtime.decode(reply(stdout))).toMatchObject({ setModel: true, nextModel: model })
    const state = blank()
    runtime.transcript({ session, state }, reply(stdout))
    expect(state.model).toBe(model)
  })

  it('reads it as before where it is bare or bold', () => {
    expect(runtime.decode(reply('Set model to Opus 5.5'))).toMatchObject({ nextModel: 'claude-opus-5-5' })
    expect(runtime.decode(reply('Set model to \u001b[1mOpus 4.8\u001b[22m and saved as your default for new sessions')))
      .toMatchObject({ nextModel: 'claude-opus-4-8' })
  })
})
