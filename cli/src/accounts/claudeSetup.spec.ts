import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { inspect } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { env } from '../config/env.js'
import { hooks } from '../engines/claude/hookContract.js'
import { harnessRules, installHookSettings, writtenRuleFiles } from '../engines/kit/hookSettings.js'
import { messagesCommand } from '../engines/kit/messagesHook.js'
import { isOurs, type HookBlock } from '../engines/kit/notifyHooks.js'
import { bridgeUrl } from '../lib/connectors/agents.js'
import { CLAUDE_ENV } from '../lib/engineAccount.js'
import { canLinkFiles } from '../testing/canLinkFiles.js'
import { holdsKey } from './claudeSetup.js'
import { prepareSetup, type SetupDeps } from './setup.js'

/** What another process writes to a settings file just after it was read here, once. */
const meanwhile = vi.hoisted(() => ({ path: '', write: (): void => {} }))
vi.mock('./files.js', async (real) => {
  const actual = await real<typeof import('./files.js')>()
  return {
    ...actual,
    readSettings: async (path: string) => {
      const text = await actual.readSettings(path)
      if (path === meanwhile.path) {
        meanwhile.path = ''
        meanwhile.write()
      }
      return text
    },
  }
})

/** The end of a path that can't be written, and how it fails there. */
const refused = vi.hoisted(() => ({ path: '', code: '' }))
vi.mock('../lib/secureState.js', async (real) => {
  const actual = await real<typeof import('../lib/secureState.js')>()
  return {
    ...actual,
    atomicWriteFileAsync: (...[file, ...rest]: Parameters<typeof actual.atomicWriteFileAsync>) =>
      refused.path && file.endsWith(refused.path) ? Promise.reject(Object.assign(new Error(`${refused.code}: write '${file}'`), { code: refused.code }))
        : actual.atomicWriteFileAsync(file, ...rest),
  }
})

type Json = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
const PORT = 19473
const MB = 1024 * 1024
let root = '', person = '', source = '', home = '', dataDir = ''
let logged: string[] = []
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'accounts-claude-setup-'))
  person = join(root, 'person')
  source = join(person, '.claude')
  home = join(root, 'accounts', '1')
  dataDir = join(root, 'data')
  for (const folder of [source, home, dataDir]) mkdirSync(folder, { recursive: true })
  meanwhile.path = ''
  refused.path = ''
  logged = []
  for (const level of ['log', 'info', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation((...line) => { logged.push(line.map(String).join(' ')) })
})
afterEach(() => {
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
})

const prepare = (over: Partial<SetupDeps> = {}, from = source, made = true) => prepareSetup(
  { id: '0123456789abcdef', engine: 'claude', home, name: null, made, key: null, number: 1 }, from, { dataDir, env: { HOME: person }, ...over })
const write = (path: string, value: unknown): void => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value, null, 2))
}
const read = (path: string): Json => JSON.parse(readFileSync(path, 'utf8')) as Json
const theirs = (settings: Json) => write(join(source, 'settings.json'), settings)
const own = (settings: Json) => write(join(home, 'settings.json'), settings)
const here = (): Json => read(join(home, 'settings.json'))
const line = (command: string): HookBlock => ({ hooks: [{ type: 'command', command }] })

describe('settings', () => {
  it('arrive by key, and what the account has itself stays', async () => {
    theirs({ model: 'opus', env: { EDITOR: 'vim', CLAUDE_CODE_SUBAGENT_MODEL: 'haiku' }, permissions: { allow: ['Bash(npm test:*)'], deny: ['Read(./private)'] }, statusLine: { type: 'command', command: 'line' }, enabledPlugins: { 'a@market': true } })
    own({ model: 'sonnet', theme: 'dark', env: { EDITOR: 'nano' }, enabledPlugins: { 'b@market': true } })
    expect(await prepare()).toEqual({ changed: 5, left: 0 })
    expect(here()).toEqual({
      model: 'sonnet', theme: 'dark', env: { EDITOR: 'nano', CLAUDE_CODE_SUBAGENT_MODEL: 'haiku' },
      enabledPlugins: { 'b@market': true, 'a@market': true },
      permissions: { allow: ['Bash(npm test:*)'], deny: ['Read(./private)'] }, statusLine: { type: 'command', command: 'line' },
    })
  })

  it('bring the answers about projects\' MCP servers, so no project asks again', async () => {
    const answers = { enabledMcpjsonServers: ['notes'], disabledMcpjsonServers: ['other'], enableAllProjectMcpServers: false }
    theirs(answers)
    await prepare()
    expect(here()).toEqual(answers)
  })

  it('that changed arrive at the next call; the ones the account changed or deleted are left', async () => {
    theirs({ model: 'opus', outputStyle: 'short', env: { A: '1', B: '1' } })
    await prepare()
    own({ ...here(), model: 'sonnet', env: { A: '1' } })
    theirs({ model: 'haiku', outputStyle: 'long one', env: { A: '2', B: '2', C: '2' } })
    expect(await prepare()).toEqual({ changed: 3, left: 0 })
    expect(here()).toEqual({ model: 'sonnet', outputStyle: 'long one', env: { A: '2', C: '2' } })
  })

  it('of another shape in the account are its own', async () => {
    theirs({ env: { A: '1' }, permissions: { allow: ['Read'] }, model: 'opus' })
    own({ env: 'none', permissions: [], model: { name: 'sonnet' } })
    expect(await prepare()).toEqual({ changed: 0, left: 0 })
    expect(here()).toEqual({ env: 'none', permissions: [], model: { name: 'sonnet' } })
  })

  it('never bring a sign-in: no helper, no forced login, no key or token by its name, no other address', async () => {
    const signIns = {
      apiKeyHelper: 'made-up-value', awsAuthRefresh: 'made-up-value', awsCredentialExport: 'made-up-value', gcpAuthRefresh: 'made-up-value',
      otelHeadersHelper: 'made-up-value', forceLoginMethod: 'made-up-value', forceLoginOrgUUID: 'made-up-value',
    }
    const names = [...CLAUDE_ENV, 'CLAUDE_CONFIG_DIR', 'MY_API_KEY', 'GITHUB_TOKEN', 'client_secret', 'DB_PASSWORD', 'OTEL_EXPORTER_OTLP_HEADERS', 'SOME_CREDENTIALS']
    theirs({
      ...signIns, model: 'opus',
      env: { ...Object.fromEntries(names.map((name) => [name, 'made-up-value'])), HTTPS_PROXY: 'http://someone:made-up-value@proxy.invalid', EDITOR: 'vim' },
      extraKnownMarketplaces: {
        open: { source: { source: 'github', repo: 'example/market' } },
        closed: { source: { source: 'url', url: 'https://market.invalid/m.json', headers: { Authorization: 'Bearer made-up-value' } } },
      },
    })
    expect(await prepare()).toEqual({ changed: 3, left: 2 })
    expect(here()).toEqual({ model: 'opus', env: { EDITOR: 'vim' }, extraKnownMarketplaces: { open: { source: { source: 'github', repo: 'example/market' } } } })
    expect(logged.join('\n')).not.toContain('made-up-value')
  })

  it('bring the counts Claude Code names in tokens: they are numbers, and nothing else of such a name comes', async () => {
    const counts = { MAX_THINKING_TOKENS: '31999', CLAUDE_CODE_MAX_OUTPUT_TOKENS: '64000', MAX_MCP_OUTPUT_TOKENS: 25000 }
    theirs({ env: { ...counts, MY_TOKENS: 'made-up-value', SOME_TOKENS: '123-456', GITHUB_TOKEN: '31999', DB_PASSWORD: '123456', MAX_TOKENS_KEY: '1' } })
    expect(await prepare()).toEqual({ changed: 3, left: 0 })
    expect(here()).toEqual({ env: counts })
  })

  it('with a key in a hook or a rule come without that one, by count', async () => {
    theirs({
      hooks: { Stop: [line('say done'), line('curl -H "Authorization: Bearer made-up-value" https://chat.invalid')], PreToolUse: [line('TOKEN=$(cat token) check')] },
      permissions: { allow: ['Bash(npm test:*)', 'Bash(API_KEY=made-up-value npm run live)', 'Bash(gh auth token:*)'] },
    })
    expect(await prepare()).toEqual({ changed: 3, left: 2 })
    expect(await prepare()).toEqual({ changed: 0, left: 2 })
    expect(logged.at(-1)).toMatch(/changed 0 · left out 2 \(with a key 2\)/)
    expect(here()).toEqual({
      hooks: { Stop: [line('say done')], PreToolUse: [line('TOKEN=$(cat token) check')] },
      permissions: { allow: ['Bash(npm test:*)', 'Bash(gh auth token:*)'] },
    })
  })

  it('over 8 MB are left out, and the log says so by count; so is a file that is no JSON', async () => {
    write(join(source, 'CLAUDE.md'), 'Be short.')
    write(join(source, 'settings.json'), `{"model":"${'x'.repeat(8 * MB)}"}`)
    write(join(person, '.claude.json'), '{"mcpServers": made-up-value')
    expect(await prepare()).toEqual({ changed: 1, left: 2 })
    expect(existsSync(join(home, 'settings.json'))).toBe(false)
    expect(logged.join('\n')).toMatch(/left out 2 \(FILE_TOO_LARGE 1, SyntaxError 1\)/)
    expect(logged.join('\n')).not.toContain('made-up-value')
  })

  it('the account\'s that can\'t be read as JSON stay as they are', async () => {
    theirs({ model: 'opus' })
    write(join(home, 'settings.json'), '{"model": ')
    expect(await prepare()).toEqual({ changed: 0, left: 1 })
    expect(readFileSync(join(home, 'settings.json'), 'utf8')).toBe('{"model": ')
  })

  it('saved with a BOM are read', async () => {
    write(join(source, 'settings.json'), `\uFEFF${JSON.stringify({ model: 'opus' })}`)
    await prepare()
    expect(here()).toEqual({ model: 'opus' })
  })

  // Windows keeps no mode.
  it.skipIf(process.platform === 'win32')('are written with the mode the account\'s have', async () => {
    theirs({ model: 'opus' })
    own({})
    chmodSync(join(home, 'settings.json'), 0o644)
    await prepare()
    expect(statSync(join(home, 'settings.json')).mode & 0o777).toBe(0o644)
  })

  it('another process writes to the account\'s in between keep what it wrote', async () => {
    theirs({ model: 'opus' })
    own({ theme: 'dark' })
    Object.assign(meanwhile, { path: join(home, 'settings.json'), write: () => own({ theme: 'dark', hooks: { Stop: [line('late')] } }) })
    expect(await prepare()).toEqual({ changed: 1, left: 0 })
    expect(here()).toEqual({ theme: 'dark', hooks: { Stop: [line('late')] }, model: 'opus' })
  })

  it('cut short after they were written are Harness\'s still at the next call', async () => {
    theirs({ model: 'opus', env: { A: '1' } })
    write(join(person, '.claude.json'), { mcpServers: { notes: { command: 'notes' } } })
    // The call ends with settings.json written and the record not saved again.
    Object.assign(meanwhile, { path: join(home, '.claude.json'), write: () => { throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' }) } })
    write(join(home, '.claude.json'), {})
    await expect(prepare()).rejects.toMatchObject({ code: 'ENOSPC' })
    expect(here()).toEqual({ model: 'opus', env: { A: '1' } })
    expect(await prepare()).toEqual({ changed: 1, left: 0 })
    theirs({ model: 'haiku', env: { A: '22' } })
    expect(await prepare()).toEqual({ changed: 2, left: 0 })
    expect(here()).toEqual({ model: 'haiku', env: { A: '22' } })
  })
})

describe('Harness\'s own hooks and permission rules', () => {
  const ours = new Set(hooks.settings.allow && 'list' in hooks.settings.allow ? harnessRules(hooks.settings.allow.rules, writtenRuleFiles(process.platform)).flat() : [])
  const install = (folder: string) => installHookSettings('claude', hooks.settings, PORT, folder)
  const isHarness = (block: HookBlock) => isOurs(block) || block.hooks.some((hook) => hook.command === messagesCommand(env.HARNESS_AGENT_MESSAGES_DIR))

  it('do not come from System default, and the person\'s beside them do', async () => {
    theirs({ hooks: { Stop: [line('say done')], PostToolUse: [{ matcher: 'Edit', ...line('format') }] }, permissions: { allow: ['Bash(npm test:*)'], deny: ['Bash(harness close:*)'] } })
    await install(source)
    expect(read(join(source, 'settings.json')).permissions.allow.length).toBeGreaterThan(1)
    expect(Object.keys(read(join(source, 'settings.json')).hooks).length).toBeGreaterThan(5)
    await prepare()
    expect(here()).toEqual({
      hooks: { Stop: [line('say done')], PostToolUse: [{ matcher: 'Edit', ...line('format') }] },
      permissions: { allow: ['Bash(npm test:*)'], deny: ['Bash(harness close:*)'] },
    })
  })

  it('in one block with the person\'s leave it alone', async () => {
    await install(source)
    const settings = read(join(source, 'settings.json'))
    settings.hooks.Stop[0].hooks.push({ type: 'command', command: 'say done' })
    theirs(settings)
    await prepare()
    expect(here()).toEqual({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'say done' }] }] } })
  })

  it('that Harness installed in the account stay as the person\'s arrive and change', async () => {
    await install(home)
    const installed = here()
    theirs({ hooks: { Stop: [line('say done')] }, permissions: { allow: ['Bash(npm test:*)'] } })
    await install(source)
    expect(await prepare()).toEqual({ changed: 2, left: 0 })
    const mine = (settings: Json) => ({
      stop: (settings.hooks.Stop as HookBlock[]).filter((block) => !isHarness(block)),
      allow: (settings.permissions.allow as string[]).filter((rule) => !ours.has(rule)),
    })
    const harness = (settings: Json) => ({
      hooks: Object.fromEntries(Object.entries(settings.hooks as Record<string, HookBlock[]>).map(([event, blocks]) => [event, blocks.filter(isHarness)])),
      allow: (settings.permissions.allow as string[]).filter((rule) => ours.has(rule)),
    })
    expect(mine(here())).toEqual({ stop: [line('say done')], allow: ['Bash(npm test:*)'] })
    expect(harness(here())).toEqual(harness(installed))

    // Installed again as an agent starts, they are no change of the account's.
    await install(home)
    theirs({ hooks: { Stop: [line('say it is done')] }, permissions: { allow: ['Bash(npm test:*)', 'Bash(npm run lint)'] } })
    expect(await prepare()).toEqual({ changed: 2, left: 0 })
    expect(mine(here())).toEqual({ stop: [line('say it is done')], allow: ['Bash(npm test:*)', 'Bash(npm run lint)'] })
    expect(harness(here())).toEqual(harness(installed))
  })
})

const theirFile = () => join(person, '.claude.json')
const servers = (mcpServers: Json) => write(theirFile(), { mcpServers })
const ownFile = () => join(home, '.claude.json')

// Only the sign-in differs between accounts: the person's preferences, and what they allowed and trusted in each
// project, are theirs whichever account an agent runs on (#5844).
describe('what Claude Code keeps of the person in .claude.json', () => {
  it('their preferences and each project\'s permissions and trust arrive; the login, its counters and the rest stay the account\'s', async () => {
    write(theirFile(), {
      theme: 'dark', editorMode: 'vim', autoUpdates: false, hasCompletedOnboarding: true, numStartups: 7, tipsHistory: { a: 1 },
      oauthAccount: { emailAddress: 'made-up@example.invalid' }, bypassPermissionsModeAccepted: true, userID: 'made-up-id',
      projects: { '/made-up/app': { allowedTools: ['Bash(npm test)'], hasTrustDialogAccepted: true, enabledMcpjsonServers: ['db'], lastSessionId: 'made-up-session', lastCost: 3 } },
    })
    write(ownFile(), { theme: 'light', numStartups: 1, userID: 'own-id', projects: { '/made-up/app': { lastSessionId: 'own-session' }, '/made-up/other': { allowedTools: [] } } })
    expect(await prepare()).toEqual({ changed: 7, left: 0 })
    expect(read(ownFile())).toEqual({
      theme: 'dark', editorMode: 'vim', autoUpdates: false, hasCompletedOnboarding: true, numStartups: 1, userID: 'own-id',
      projects: {
        '/made-up/app': { lastSessionId: 'own-session', allowedTools: ['Bash(npm test)'], hasTrustDialogAccepted: true, enabledMcpjsonServers: ['db'] },
        '/made-up/other': { allowedTools: [] },
      },
    })
    const record = readFileSync(join(dataDir, 'accounts-setup', '0123456789abcdef.json'), 'utf8')
    for (const word of ['made-up', 'example.invalid', 'npm test', 'theme', 'dark']) expect(record + logged.join('\n')).not.toContain(word)
  })

  it('one the account changed is left, and one it did not follows the person\'s', async () => {
    write(theirFile(), { theme: 'dark', editorMode: 'vim', projects: { '/made-up/app': { allowedTools: ['a'] } } })
    await prepare()
    write(ownFile(), { theme: 'light', editorMode: 'vim', projects: { '/made-up/app': { allowedTools: ['a'] } } })
    write(theirFile(), { theme: 'dark-daltonized', editorMode: 'normal', projects: { '/made-up/app': { allowedTools: ['a', 'b'] } } })
    expect(await prepare()).toEqual({ changed: 2, left: 0 })
    expect(read(ownFile())).toEqual({ theme: 'light', editorMode: 'normal', projects: { '/made-up/app': { allowedTools: ['a', 'b'] } } })
  })

  it('a variable that names a key, or takes Claude Code to another folder or off the subscription, stays behind', async () => {
    write(theirFile(), { env: { EDITOR: 'vim', ANTHROPIC_API_KEY: 'made-up', CLAUDE_CONFIG_DIR: '/made-up', MY_TOKEN: 'made-up' } })
    await prepare()
    expect(read(ownFile())).toEqual({ env: { EDITOR: 'vim' } })
  })

  it('an onboarding not done is no news: only a done one comes', async () => {
    write(theirFile(), { hasCompletedOnboarding: false, theme: 'dark' })
    await prepare()
    expect(read(ownFile())).toEqual({ theme: 'dark' })
  })
})

describe('MCP servers', () => {

  it('of the person arrive by name, and nothing else of that file', async () => {
    write(theirFile(), {
      mcpServers: { notes: { type: 'stdio', command: 'notes', args: ['serve'], env: { NOTES_DIR: '/tmp/notes' } }, web: { type: 'http', url: 'https://mcp.invalid/mcp' } },
      oauthAccount: { emailAddress: 'made-up@example.invalid' }, projects: { '/made-up': { mcpServers: { inner: { command: 'inner' } } } }, numStartups: 7,
    })
    write(ownFile(), { numStartups: 1, oauthAccount: { emailAddress: 'other@example.invalid' }, mcpServers: { mine: { command: 'mine' } } })
    expect(await prepare()).toEqual({ changed: 2, left: 0 })
    expect(read(ownFile())).toEqual({
      numStartups: 1, oauthAccount: { emailAddress: 'other@example.invalid' },
      mcpServers: { mine: { command: 'mine' }, notes: { type: 'stdio', command: 'notes', args: ['serve'], env: { NOTES_DIR: '/tmp/notes' } }, web: { type: 'http', url: 'https://mcp.invalid/mcp' } },
    })
    const record = readFileSync(join(dataDir, 'accounts-setup', '0123456789abcdef.json'), 'utf8')
    for (const word of ['made-up', 'example.invalid', 'numStartups', 'projects', '/tmp/notes', 'mcp.invalid']) expect(record + logged.join('\n')).not.toContain(word)
  })

  it('in a folder with no such file yet make one with them alone, for this user', async () => {
    servers({ notes: { command: 'notes' } })
    await prepare()
    expect(read(ownFile())).toEqual({ mcpServers: { notes: { command: 'notes' } } })
    if (process.platform !== 'win32') expect(statSync(ownFile()).mode & 0o777).toBe(0o600)
  })

  it('none to bring: no file is made, and the account\'s is not written', async () => {
    write(theirFile(), { numStartups: 7 })
    await prepare()
    expect(existsSync(ownFile())).toBe(false)
  })

  it('one the account changed or removed is left', async () => {
    servers({ a: { command: 'a' }, b: { command: 'b' }, c: { command: 'c' } })
    await prepare()
    write(ownFile(), { mcpServers: { a: { command: 'a', args: ['mine'] }, c: { command: 'c' } } })
    servers({ a: { command: 'a2' }, b: { command: 'b2' }, c: { command: 'c2' } })
    expect(await prepare()).toEqual({ changed: 1, left: 0 })
    expect(read(ownFile())).toEqual({ mcpServers: { a: { command: 'a', args: ['mine'] }, c: { command: 'c2' } } })
  })

  it('of Harness\'s connections stay behind, whichever way they reach the bridge: the restart writes them', async () => {
    const shim = join(root, 'connections', 'mcp-shim.mjs')
    servers({
      linear: { type: 'stdio', command: '/managed/node', args: [shim, '--socket', '/tmp/bridge.sock', 'linear'] },
      notion: { type: 'stdio', command: 'C:\\managed\\node.exe', args: ['C:\\data\\connections\\mcp-shim.mjs', '--pipe', 'C:\\data\\bridge-pipe.json', 'notion'] },
      github: { type: 'http', url: bridgeUrl('k'.repeat(43), 'github', 51793) },
      mine: { type: 'http', url: 'http://127.0.0.1:8080/mcp' },
    })
    expect(await prepare()).toEqual({ changed: 1, left: 0 })
    expect(read(ownFile())).toEqual({ mcpServers: { mine: { type: 'http', url: 'http://127.0.0.1:8080/mcp' } } })
  })

  it('come from the folder System default was moved to', async () => {
    const moved = join(person, 'moved')
    write(join(moved, '.claude.json'), { mcpServers: { moved: { command: 'moved' } } })
    servers({ other: { command: 'other' } })
    await prepare({ env: { HOME: person, CLAUDE_CONFIG_DIR: moved } }, moved)
    expect(read(ownFile())).toEqual({ mcpServers: { moved: { command: 'moved' } } })
  })
})

describe('MCP servers come whole, also one that holds a key', () => {
  /** In every name, value and address of these, so any of them shows wherever it is said. */
  const MARK = 'Zq9Z'
  const held = {
    [`${MARK}server`]: { type: 'stdio', command: 'notes', args: ['--api-key', `${MARK}argument`], env: { [`${MARK}_API_KEY`]: `${MARK}value`, NOTES_TOKEN: `${MARK}token` } },
    [`${MARK}web`]: { type: 'http', url: `https://someone:${MARK}password@${MARK}.invalid/mcp?key=${MARK}`, headers: { Authorization: `Bearer ${MARK}header` }, headersHelper: `${MARK}helper` },
  }
  const modeOf = (path: string) => statSync(path).mode & 0o777
  const posix = process.platform !== 'win32'

  it('as the person has it, in a file this user alone may read', async () => {
    servers(held)
    expect(await prepare()).toEqual({ changed: 2, left: 0 })
    expect(read(ownFile())).toEqual({ mcpServers: held })
    if (posix) expect(modeOf(ownFile())).toBe(0o600)
  })

  // Windows keeps no mode.
  it.skipIf(!posix)('into the account\'s file, which no more may read than before', async () => {
    for (const mode of [0o600, 0o640]) {
      write(ownFile(), { mcpServers: {} })
      chmodSync(ownFile(), mode)
      servers({ ...held, another: { command: String(mode) } })
      rmSync(join(dataDir, 'accounts-setup'), { recursive: true, force: true })
      await prepare()
      expect(Object.keys(read(ownFile()).mcpServers)).toHaveLength(3)
      expect(modeOf(ownFile())).toBe(mode)
    }
  })

  it('only into a folder Harness made: in one the person linked, .claude.json stays byte for byte', async () => {
    servers(held)
    theirs({ model: 'opus' })
    const before = '{"mcpServers": {"mine":{"command":"mine"}},\n\t"numStartups":3}'
    write(ownFile(), before)
    const at = statSync(ownFile()).mtimeMs
    expect(await prepare({}, source, false)).toEqual({ changed: 0, left: 0 })
    expect(readFileSync(ownFile(), 'utf8')).toBe(before)
    expect(statSync(ownFile()).mtimeMs).toBe(at)
    expect([readdirSync(home), readdirSync(dataDir)]).toEqual([['.claude.json'], []])
  })

  it.skipIf(!canLinkFiles)('nor through a link in a folder Harness made to a .claude.json that is elsewhere', async () => {
    servers(held)
    const elsewhere = join(root, 'elsewhere.json')
    write(elsewhere, '{"mcpServers":{}}')
    symlinkSync(elsewhere, ownFile())
    expect(await prepare()).toEqual({ changed: 0, left: 0 })
    expect(readFileSync(elsewhere, 'utf8')).toBe('{"mcpServers":{}}')
  })

  /** Every file below [folder], as one text. */
  const textOf = (folder: string): string => readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile()).map((entry) => entry.name + readFileSync(join(entry.parentPath, entry.name), 'utf8')).join('\n')
  /** No JSON, and the parser's own message quotes the place where it stops. */
  const broken = `{"mcpServers":{"${MARK}server":{"env":{"NOTES_TOKEN":${MARK}value"}}}}`

  it.each<[string, () => void, { changed: number; left: number } | string]>([
    ['they arrive', () => {}, { changed: 3, left: 0 }],
    ['the person\'s file can\'t be parsed', () => write(theirFile(), broken), { changed: 1, left: 1 }],
    ['the account\'s file can\'t be parsed', () => write(ownFile(), broken), { changed: 1, left: 1 }],
    ['the person\'s file is over 8 MB', () => write(theirFile(), { mcpServers: held, rest: 'x'.repeat(8 * MB) }), { changed: 1, left: 1 }],
    ['the write fails', () => Object.assign(refused, { path: '.claude.json', code: 'EIO' }), { changed: 1, left: 1 }],
    ['the disk is full as they are written', () => Object.assign(refused, { path: '.claude.json', code: 'ENOSPC' }), 'ENOSPC'],
    ['the disk is full before they are', () => { theirs({ model: 'opus' }); Object.assign(refused, { path: 'settings.json', code: 'ENOSPC' }) }, 'ENOSPC'],
    ['the copy fails half-way', () => { mkdirSync(join(home, 'CLAUDE.md.harness-part'), { recursive: true }) }, { changed: 2, left: 1 }],
  ])('no name, value or address of one is in a log line, an error, the record or the answer when %s', async (_, break_, ends) => {
    expect(() => JSON.parse(broken)).toThrow(MARK)
    write(join(source, 'CLAUDE.md'), 'Be short.')
    servers(held)
    break_()
    const [end] = await Promise.allSettled([prepare()])
    if (typeof ends === 'string') expect(end).toMatchObject({ status: 'rejected', reason: { code: ends } })
    else expect(end).toEqual({ status: 'fulfilled', value: ends })
    const error = end.status === 'rejected' ? inspect(end.reason, { depth: null, showHidden: true }) + String(end.reason) + (end.reason as Error).stack : ''
    const record = textOf(dataDir)
    expect(record).toContain('CLAUDE.md')
    for (const said of [logged.join('\n'), error, record, JSON.stringify(end)]) expect(said).not.toContain(MARK)
  })
})

describe('whether something holds a key', () => {
  it.each<[string, Json]>([
    ['its environment', { command: 'notes', env: { NOTES_API_KEY: 'made-up-value' } }],
    ['a header', { type: 'http', url: 'https://mcp.invalid', headers: { Authorization: 'Bearer made-up-value' } }],
    ['an argument', { command: 'notes', args: ['--api-key', 'made-up-value'] }],
    ['an argument and its value in one', { command: 'notes', args: ['--access-token=made-up-value'] }],
    ['a header given as an argument', { command: 'npx', args: ['mcp-remote', 'https://mcp.invalid', '--header', 'Authorization: Bearer made-up-value'] }],
    ['a variable given as an argument', { command: 'docker', args: ['run', '-e', 'NOTES_TOKEN=made-up-value', 'notes'] }],
    ['its address', { type: 'http', url: 'https://mcp.invalid/mcp?apiKey=made-up-value' }],
    ['what a helper prints', { type: 'http', url: 'https://mcp.invalid', headersHelper: 'made-up-value' }],
    ['a value that looks like one', { command: 'notes', env: { NOTES: `ghp_${'a1B2'.repeat(9)}` } }],
    ['a sign-in in an address', { command: 'db', args: ['postgres://someone:made-up-value@db.invalid/main'] }],
    ['the default of a variable', { command: 'notes', env: { NOTES_TOKEN: '${NOTES_TOKEN:-made-up-value}' } }],
  ])('yes, with one in %s', (_, server) => expect(holdsKey(server)).toBe(true))

  it.each<[string, Json]>([
    ['in its environment', { command: 'notes', env: { NOTES_API_KEY: '${NOTES_API_KEY}', NOTES_DIR: '/tmp' } }],
    ['in a header', { type: 'http', url: 'https://mcp.invalid', headers: { Authorization: 'Bearer ${NOTES_TOKEN}' } }],
    ['only by what they are called', { command: 'notes', env: { MAX_TOKENS: '4096', TOKEN_URL: 'https://id.invalid/token', USE_AUTH: 'true' } }],
    ['in its arguments', { command: 'docker', args: ['run', '-i', '-e', 'NOTES_TOKEN', 'example/token-notes', 'serve'] }],
  ])('no, where it names one %s', (_, server) => expect(holdsKey(server)).toBe(false))
})

describe('plugins', () => {
  const plugins = (folder: string, ids: string[]) => {
    for (const id of ids) write(join(source, 'plugins/cache/market', id, '1.0.0/skills/do/SKILL.md'), id)
    write(join(source, 'plugins/marketplaces/market/.claude-plugin/marketplace.json'), '{}')
    write(join(source, 'plugins/installed_plugins.json'), {
      version: 2,
      plugins: Object.fromEntries(ids.map((id) => [`${id}@market`, [{ scope: 'user', installPath: join(folder, 'plugins/cache/market', id, '1.0.0'), version: '1.0.0' }]])),
    })
    write(join(source, 'plugins/known_marketplaces.json'), {
      market: { source: { source: 'github', repo: 'example/market' }, installLocation: join(folder, 'plugins/marketplaces/market') },
      local: { source: { source: 'directory', path: join(person, 'market') }, installLocation: join(person, 'market') },
      beside: { source: { source: 'directory', path: join(folder, 'my-market') }, installLocation: join(folder, 'my-market') },
      closed: { source: { source: 'git', url: 'https://made-up-value@git.invalid/market.git' }, installLocation: join(folder, 'plugins/marketplaces/closed') },
    })
  }

  it('arrive whole, and their records name the new folder', async () => {
    plugins(source, ['a'])
    write(join(source, 'plugins/data/a/state.json'), 'made-up-value')
    expect((await prepare()).left).toBe(1)
    expect(readFileSync(join(home, 'plugins/cache/market/a/1.0.0/skills/do/SKILL.md'), 'utf8')).toBe('a')
    expect(read(join(home, 'plugins/installed_plugins.json'))).toEqual({
      version: 2, plugins: { 'a@market': [{ scope: 'user', installPath: join(home, 'plugins/cache/market/a/1.0.0'), version: '1.0.0' }] },
    })
    expect(read(join(home, 'plugins/known_marketplaces.json'))).toEqual({
      market: { source: { source: 'github', repo: 'example/market' }, installLocation: join(home, 'plugins/marketplaces/market') },
      local: { source: { source: 'directory', path: join(person, 'market') }, installLocation: join(person, 'market') },
      beside: { source: { source: 'directory', path: join(source, 'my-market') }, installLocation: join(source, 'my-market') },
    })
    expect(readdirSync(join(home, 'plugins')).sort()).toEqual(['cache', 'installed_plugins.json', 'known_marketplaces.json', 'marketplaces'])
  })

  it('leave a clone\'s git config behind: its address can hold a token', async () => {
    plugins(source, ['a'])
    for (const path of ['config', 'modules/inner/config', 'HEAD']) write(join(source, 'plugins/marketplaces/market/.git', path), 'made-up-value')
    await prepare()
    expect(readdirSync(join(home, 'plugins/marketplaces/market/.git'))).toEqual(['HEAD'])
  })

  it('do so too when System default is a link and its records name the real folder', async () => {
    const dotfiles = join(person, 'dotfiles')
    mkdirSync(dotfiles)
    rmSync(source, { recursive: true })
    symlinkSync(dotfiles, source, 'junction')
    plugins(realpathSync(dotfiles), ['a'])
    await prepare()
    expect(read(join(home, 'plugins/installed_plugins.json')).plugins['a@market'][0].installPath).toBe(join(home, 'plugins/cache/market/a/1.0.0'))
  })

  it('installed later arrive, and the account\'s own and the ones it removed are left', async () => {
    plugins(source, ['a', 'b'])
    await prepare()
    const record = read(join(home, 'plugins/installed_plugins.json'))
    delete record.plugins['b@market']
    record.plugins['mine@market'] = [{ scope: 'user', installPath: '/mine' }]
    write(join(home, 'plugins/installed_plugins.json'), record)
    plugins(source, ['a', 'b', 'c'])
    await prepare()
    expect(Object.keys(read(join(home, 'plugins/installed_plugins.json')).plugins)).toEqual(['a@market', 'mine@market', 'c@market'])
    expect(readFileSync(join(home, 'plugins/cache/market/c/1.0.0/skills/do/SKILL.md'), 'utf8')).toBe('c')
  })
})
