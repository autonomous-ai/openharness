/**
 * The folder's trust, as a restart into another home leaves it there: real settings files in throwaway homes. The launch
 * itself is a stand-in that prepares its hooks, as every launch does (restartHome.spec.ts has the real one).
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { NativeLaunch } from '../../engines/nativeLaunch.js'
import { recordTrustIn } from '../../engines/kit/folderTrust.js'
import type { RegisteredSession } from '../../lib/registry.js'
import { prepareHomeRestart, type HomeLaunchDeps } from './restartHome.js'

vi.mock('../../engines/kit/folderTrust.js', async (original) => {
  const actual = await original<typeof import('../../engines/kit/folderTrust.js')>()
  return { ...actual, recordTrustIn: vi.fn(actual.recordTrustIn) }
})

const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
const PLACE = { claude: join('projects', '-work', 's1.jsonl'), codex: join('sessions', '2026', 'rollout-s1.jsonl') }
let root: string, a: string, b: string, work: string
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'restart-home-trust-')))
  ;[a, b, work] = ['a', 'b', 'work'].map((name) => { mkdirSync(join(root, name)); return join(root, name) }) as [string, string, string]
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  Object.defineProperty(process, 'platform', platform)
  vi.restoreAllMocks(); vi.mocked(recordTrustIn).mockReset()
  rmSync(root, { recursive: true, force: true })
})

/** Moves a conversation of [engine] in [cwd] from a to b. [hooks] runs as the new home's hooks are prepared. */
async function move(engine: 'claude' | 'codex', { cwd = work as string | null, on = process.platform, hooks = () => true } = {}) {
  for (const folder of [a, b]) { mkdirSync(dirname(join(folder, PLACE[engine])), { recursive: true }); writeFileSync(join(folder, PLACE[engine]), 'x') }
  const session = { agentId: 'agent-1', sessionId: 's1', engine, cwd, launch: { state: 'ready' }, permissionMode: 'auto',
    ...(engine === 'codex' ? { codexHome: a } : { claudeHome: a }), transcriptPath: join(a, PLACE[engine]) } as RegisteredSession
  const deps: HomeLaunchDeps = {
    native: async (_engine, source) => ({ ok: true, launch: {
      environment: { HOME: root, ...(source.codexHome ? { CODEX_HOME: source.codexHome } : {}), ...(source.claudeHome ? { CLAUDE_CONFIG_DIR: source.claudeHome } : {}) },
      opencodeMajor: null, proofs: [], current: () => true, permission: async () => 'supported',
      prepareHooks: async () => source.codexHome === b || source.claudeHome === b ? hooks() : true,
    } satisfies NativeLaunch }),
    relaunchOverrides: async (_session, _source, current, native) => {
      // Only here: the paths of these files are this computer's.
      Object.defineProperty(process, 'platform', { ...platform, value: on })
      const ok = await native!.prepareHooks(1, current!, {})
      Object.defineProperty(process, 'platform', platform)
      return ok ? { ok: true, overrides: { native, env: { ...native!.environment }, extraArgs: [], clearEnv: [] } } : { ok: false, error: 'NATIVE_LAUNCH_HELD', detail: 'Waiting.' }
    },
    downgradedPermission: async () => ({}), liveBypassPermission: async () => false, syncProfileHome: async () => [],
  }
  return prepareHomeRestart(deps, session, { home: b, sessionId: 's1', transcriptBytes: 1 }, () => true)
}
const accepted = (cwd: string) => ({ projects: { [cwd]: { allowedTools: [], hasTrustDialogAccepted: true } } })
const write = (path: string, value: unknown) => writeFileSync(path, JSON.stringify(value, null, 2))

it('a folder trusted in the old Claude Code home is trusted in the new, whose other keys keep their bytes', async () => {
  write(join(a, '.claude.json'), accepted(work))
  const others = { oauthAccount: { emailAddress: 'someone@example.com' }, numStartups: 12, tips: { 'ünï': [1, 2.5, null] }, projects: { '/other': { hasTrustDialogAccepted: false } } }
  write(join(b, '.claude.json'), others)
  const before = readFileSync(join(b, '.claude.json'), 'utf8')
  let atHooks = ''
  expect((await move('claude', { hooks: () => { atHooks = readFileSync(join(b, '.claude.json'), 'utf8'); return true } })).ok).toBe(true)
  const after = readFileSync(join(b, '.claude.json'), 'utf8')
  // Written before the hooks, and by nothing after them.
  expect(after).toBe(atHooks)
  expect(JSON.parse(after).projects[work]).toEqual({ allowedTools: [], hasTrustDialogAccepted: true })
  const { [work]: _added, ...projects } = JSON.parse(after).projects
  expect(JSON.stringify({ ...JSON.parse(after), projects }, null, 2)).toBe(before)
  const added = `,\n    ${JSON.stringify(work)}: {\n      "allowedTools": [],\n      "hasTrustDialogAccepted": true\n    }`
  expect(after.replace(added, '')).toBe(before)
})

it('a folder trusted in the old Codex home is trusted in the new, whose other lines keep their bytes', async () => {
  writeFileSync(join(a, 'config.toml'), `[projects.${JSON.stringify(work)}]\ntrust_level = "trusted"\n`)
  writeFileSync(join(b, 'config.toml'), '# mine\nmodel = "gpt-6"\n')
  expect((await move('codex')).ok).toBe(true)
  expect(readFileSync(join(b, 'config.toml'), 'utf8')).toBe(`# mine\nmodel = "gpt-6"\n\n[projects.${JSON.stringify(work)}]\ntrust_level = "trusted"\n`)
})

it.each([
  ['claude', '.claude.json', '{"projects":{}}'], ['codex', 'config.toml', 'model = "gpt-6"\n'],
] as const)('a folder the old %s home does not trust is not trusted in the new', async (engine, file, text) => {
  writeFileSync(join(a, file), text); writeFileSync(join(b, file), text)
  expect((await move(engine)).ok).toBe(true)
  expect(recordTrustIn).not.toHaveBeenCalled()
  expect(readFileSync(join(b, file), 'utf8')).toBe(text)
})

it.each([
  ['no settings of its own', null], ['settings of its own', '{"permissions": {"allow": ["Bash(ls)"]},   "disabledMcpjsonServers": ["mail"]}'],
])('a project with %s keeps them as they are: an MCP server from a folder above, approved in the old home alone, is not turned off', async (_what, own) => {
  const above = join(root, 'above'), cwd = join(above, 'project'), settings = join(cwd, '.claude', 'settings.local.json')
  mkdirSync(join(cwd, '.claude'), { recursive: true })
  write(join(above, '.mcp.json'), { mcpServers: { notes: { command: 'notes' } } })
  write(join(a, 'settings.json'), { enabledMcpjsonServers: ['notes'] })
  if (own !== null) writeFileSync(settings, own)
  write(join(a, '.claude.json'), accepted(cwd)); write(join(b, '.claude.json'), {})
  expect((await move('claude', { cwd })).ok).toBe(true)
  expect(JSON.parse(readFileSync(join(b, '.claude.json'), 'utf8')).projects[cwd].hasTrustDialogAccepted).toBe(true)
  expect(existsSync(settings) ? readFileSync(settings, 'utf8') : null).toBe(own)
})

it('a home its engine never ran in gets no settings file, and a harness with no folder no trust', async () => {
  write(join(a, '.claude.json'), accepted(work))
  expect((await move('claude', { cwd: null })).ok).toBe(true)
  expect(recordTrustIn).not.toHaveBeenCalled()
  expect((await move('claude')).ok).toBe(true)
  expect(existsSync(join(b, '.claude.json'))).toBe(false)
})

it.each([
  ['claude', '.claude.json'], ['codex', 'config.toml'],
] as const)('on Windows another case of the folder is the same folder, in the old %s home and in the new', async (engine, file) => {
  const trust = (cwd: string) => engine === 'claude' ? JSON.stringify(accepted(cwd)) : `[projects.${JSON.stringify(cwd)}]\ntrust_level = "trusted"\n`
  writeFileSync(join(a, file), trust(work.toUpperCase()))
  writeFileSync(join(b, file), engine === 'claude' ? '{}' : '')
  expect((await move(engine, { on: 'win32' })).ok).toBe(true)
  expect(readFileSync(join(b, file), 'utf8')).toContain(JSON.stringify(work))
  // Trusted there already, under yet another case: nothing to write.
  const already = trust(work.toUpperCase())
  writeFileSync(join(b, file), already)
  expect((await move(engine, { on: 'win32' })).ok).toBe(true)
  expect(readFileSync(join(b, file), 'utf8')).toBe(already)
})

it('goes on without the trust when it cannot be written, and says so with no path', async () => {
  write(join(a, '.claude.json'), accepted(work))
  vi.mocked(recordTrustIn).mockImplementation(() => { throw Object.assign(new Error(`EACCES: ${b}`), { code: 'EACCES' }) })
  expect((await move('claude')).ok).toBe(true)
  const lines = vi.mocked(console.warn).mock.calls.map((line) => line.join(' ')).join('\n')
  expect(lines).toContain('EACCES')
  expect(lines).not.toContain(root)
})
