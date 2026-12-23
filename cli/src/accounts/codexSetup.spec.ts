import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { parse } from 'smol-toml'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { bridgeUrl } from '../lib/connectors/agents.js'
import { prepareSetup } from './setup.js'

let root = '', source = '', home = '', dataDir = ''
let logged: string[] = []
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'accounts-codex-setup-'))
  source = join(root, 'person', '.codex')
  home = join(root, 'accounts', '1')
  dataDir = join(root, 'data')
  for (const folder of [source, home, dataDir]) mkdirSync(folder, { recursive: true })
  logged = []
  for (const level of ['log', 'info', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation((...line) => { logged.push(line.map(String).join(' ')) })
})
afterEach(() => {
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
})

const prepare = (made = true) => prepareSetup(
  { id: '0123456789abcdef', engine: 'codex', home, name: null, made, key: null, number: 1 }, source, { dataDir, env: { HOME: join(root, 'person') }, leaving: () => false })
const put = (path: string, text: string, folder = source): void => {
  mkdirSync(dirname(join(folder, path)), { recursive: true })
  writeFileSync(join(folder, path), text)
}
const theirs = (text: string) => put('config.toml', text)
const own = (text: string) => put('config.toml', text, home)
const here = (): string => readFileSync(join(home, 'config.toml'), 'utf8')
const settings = () => parse(here())
const record = (): string => readFileSync(join(dataDir, 'accounts-setup', '0123456789abcdef.json'), 'utf8')

// The folders of the person's setup are System default's, linked, so an install, an update or a rule approved there is one
// here at once; anything not named stays the account's own, its sign-in with it (#5900).
describe('Codex\'s folders', () => {
  const recordFile = () => join(dataDir, 'accounts-setup', '0123456789abcdef.json')
  /** What [folder] holds besides the conversations, which the history step links (codexHistory.ts). */
  const setupIn = (folder: string): string[] => readdirSync(folder).filter((name) => !['sessions', 'archived_sessions', 'thread-writer-locks'].includes(name)).sort()
  const isLink = (path: string): boolean => lstatSync(join(home, path)).isSymbolicLink()

  it('each comes as a link to System default\'s, with no file copied, and what is new there is here at once', async () => {
    const folders = ['skills', 'rules', 'agents', 'plugins', 'memories', 'memories_v2', 'memories_extensions', 'themes', 'pets', 'avatars',
      'worktrees', 'prompts']
    for (const folder of folders) put(`${folder}/a.md`, 'Theirs.')
    expect(await prepare()).toEqual({ changed: folders.length, left: 0 })
    for (const folder of folders) expect(realpathSync(join(home, folder))).toBe(realpathSync(join(source, folder)))
    expect(setupIn(home).filter((name) => !isLink(name))).toEqual([])
    put('skills/new/SKILL.md', 'New.')
    expect(readFileSync(join(home, 'skills/new/SKILL.md'), 'utf8')).toBe('New.')
    expect(await prepare()).toEqual({ changed: 0, left: 0 })
  })

  it('their instructions at the top come as copies, and a saved or half-written copy of them does not', async () => {
    const files = ['AGENTS.md', 'AGENTS.override.md']
    for (const file of files) put(file, `${file} of theirs`)
    for (const copy of ['AGENTS.md.bak', 'AGENTS.override.md.tmp', 'AGENTS copy.md~']) put(copy, 'made-up')
    expect(await prepare()).toEqual({ changed: files.length, left: 0 })
    expect(setupIn(home)).toEqual([...files].sort())
    for (const file of files) expect(lstatSync(join(home, file)).isFile()).toBe(true)
  })

  it('anything not named stays the account\'s own, counted once: its sign-in, Codex\'s state, another tool\'s folder', async () => {
    const paths = ['auth.json', 'secrets/a', 'state_5.sqlite', 'app-server-daemon/a', 'shell_snapshots/a.sh', 'models_cache.json',
      'installation_id', 'hooks.json', 'history.jsonl', '.env', 'work.config.toml', 'environments.toml', 'managed_config.toml',
      'a-tool-of-theirs/a.md', 'a-later-codex.json']
    for (const path of paths) put(path, 'made-up')
    expect(await prepare()).toEqual({ changed: 0, left: 0 })
    expect(await prepare()).toEqual({ changed: 0, left: 0 })
    expect(setupIn(home)).toEqual([])
    expect(logged.filter((line) => line.includes('stays the account\'s own'))).toEqual([`[accounts] codex setup · stays the account's own: ${paths.length}`])
    expect(logged.join('\n')).not.toMatch(/auth|secrets|environments/)
  })

  it('a folder an earlier release copied makes way for the link, with Harness\'s rule and Codex\'s own skills that each home had', async () => {
    put('rules/default.rules', 'allow make')
    put('skills/team/SKILL.md', 'Theirs.')
    put('rules/default.rules', 'allow make', home)
    put('rules/harness.rules', 'Harness\'s.', home)
    put('skills/team/SKILL.md', 'Theirs.', home)
    put('skills/.system/imagegen/SKILL.md', 'Codex\'s.', home)
    const copied = (path: string) => {
      const { size, mtimeMs: time } = statSync(join(source, path))
      return [path, { hash: createHash('sha256').update(readFileSync(join(source, path))).digest('hex'), size, time }]
    }
    mkdirSync(dirname(recordFile()), { recursive: true })
    writeFileSync(recordFile(), JSON.stringify({ files: Object.fromEntries(['rules/default.rules', 'skills/team/SKILL.md'].map(copied)), merged: {} }))
    const before = readdirSync(source, { recursive: true, encoding: 'utf8' }).sort()
    expect(await prepare()).toEqual({ changed: 2, left: 0 })
    for (const folder of ['rules', 'skills']) expect(realpathSync(join(home, folder))).toBe(realpathSync(join(source, folder)))
    expect(setupIn(source).flatMap((name) => [name, ...readdirSync(join(source, name), { recursive: true }).map((path) => join(name, String(path)))]).sort()).toEqual(before)
  })

  it('a folder the account changed stays its own, and is counted as left out', async () => {
    put('skills/team/SKILL.md', 'Theirs.')
    put('skills/mine/SKILL.md', 'Mine.', home)
    expect(await prepare()).toEqual({ changed: 0, left: 1 })
    expect(isLink('skills')).toBe(false)
    expect(readFileSync(join(home, 'skills/mine/SKILL.md'), 'utf8')).toBe('Mine.')
  })
})

describe('config.toml', () => {
  it('arrives by key and table, with no comment of the person\'s', async () => {
    theirs([
      '# made-up-comment', 'model = "gpt-made-up" # made-up-comment', 'approval_policy = \'on-request\'', 'project_doc_max_bytes = 65536', '',
      '[tui]', 'theme = "dark"', 'status_line = ["model",', '  "branch"]', '', '[tui.model_availability_nux]', '"gpt-5.5" = 4', '',
      '[profiles.work]', 'model = "gpt-work"', '', '[[skills.config]]', 'name = "a"', 'enabled = false', '[[skills.config]]', 'name = "b"', 'enabled = true',
    ].join('\n'))
    expect(await prepare()).toEqual({ changed: 8, left: 0 })
    expect(here()).toBe([
      'model = "gpt-made-up"', 'approval_policy = "on-request"', 'project_doc_max_bytes = 65536', '',
      '[tui]', 'theme = "dark"', 'status_line = [ "model", "branch" ]', '', '[tui.model_availability_nux]', '"gpt-5.5" = 4', '',
      '[profiles.work]', 'model = "gpt-work"', '', '[[skills.config]]', 'name = "a"', 'enabled = false', '', '[[skills.config]]', 'name = "b"', 'enabled = true', '',
    ].join('\n'))
    expect(await prepare()).toEqual({ changed: 0, left: 0 })
  })

  it('keeps each value the kind it is', async () => {
    theirs('a = 1.0\nb = 9007199254740993\nc = 2026-12-19T10:00:00+07:00\nd = 2026-12-19\ne = 1e3\nf = [[1, 2], ["x"]]\n\n["a.b"]\n"c d" = "\\u007f\\n"\n')
    await prepare()
    const exact = (text: string) => parse(text, { integersAsBigInt: true })
    expect(exact(here())).toEqual(exact(readFileSync(join(source, 'config.toml'), 'utf8')))
  })

  it('of the account keeps its comments, order and tables byte for byte', async () => {
    const before = [
      '# Mine.', '', 'sandbox_mode   =   "read-only"  # careful', 'developer_instructions = """', 'Be short.', '', '# not a comment"""', '', '# About the look.',
      '[tui]   # look', '  theme = \'light\'', '', '# my servers', '[mcp_servers."mine"]', 'command = "mine"', 'args = [', '  "a", # first', ']', '', '# The end.', '', '',
    ]
    own(before.join('\n'))
    theirs('model = "gpt-made-up"\nsandbox_mode = "workspace-write"\n[tui]\ntheme = "dark"\nalternate_screen = "never"\n[mcp_servers.mine]\ncommand = "theirs"\n[mcp_servers.notes]\ncommand = "notes"\n[features]\nmemories = true\n')
    expect(await prepare()).toEqual({ changed: 4, left: 0 })
    expect(here().split('\n')).toEqual([
      ...before.slice(0, 7), 'model = "gpt-made-up"', ...before.slice(7, 11), 'alternate_screen = "never"', ...before.slice(11), '[features]', 'memories = true', '',
      '[mcp_servers.notes]', 'command = "notes"', '',
    ])
  })

  it('that changed arrives in its place; what the account changed or deleted is left', async () => {
    theirs('model = "a"\npersonality = "a"\nweb_search = "a"\n[tui]\ntheme = "a"\n[mcp_servers.one]\ncommand = "a"\n[mcp_servers.one.env]\nA = "1"\n[mcp_servers.two]\ncommand = "a"\n[mcp_servers.three]\ncommand = "a"\n')
    await prepare()
    own(here().replace('personality = "a"', 'personality = "mine"').replace('web_search = "a"\n', '').replace('[mcp_servers.two]\n', '[mcp_servers.two]\n# Mine now.\n')
      .replace('[mcp_servers.three]\ncommand = "a"', '[mine]\nx = 1'))
    theirs('model = "b"\npersonality = "b"\nweb_search = "b"\n[tui]\ntheme = "b"\n[mcp_servers.one]\ncommand = "b"\n[mcp_servers.two]\ncommand = "b"\n[mcp_servers.three]\ncommand = "b"\n')
    expect(await prepare()).toEqual({ changed: 3, left: 0 })
    expect(here()).toBe('model = "b"\npersonality = "mine"\n\n[tui]\ntheme = "b"\n\n[mcp_servers.one]\ncommand = "b"\n\n[mcp_servers.two]\n# Mine now.\ncommand = "a"\n\n[mine]\nx = 1\n')
  })

  it('that became a table, or no table, arrives so', async () => {
    theirs('approval_policy = "never"\n[features]\nagents = true\napps = true\n[features.memory]\nsize = 1\n')
    await prepare()
    theirs('[features]\nmemory = true\n[features.agents]\nmost = 4\n[features.apps]\nmost = 4\n')
    expect(await prepare()).toEqual({ changed: 3, left: 0 })
    expect(settings()).toEqual({ approval_policy: 'never', features: { agents: { most: 4 }, apps: { most: 4 }, memory: true } })
  })

  it('of the account stays as it is where a table is written in one line or by dots', async () => {
    const before = 'tui = { theme = "light" }\nfeatures.apps = true\nhistory = "none"\n'
    own(before)
    theirs('[tui]\ntheme = "dark"\nnotifications = true\n[features]\nmemories = true\n[history]\npersistence = "none"\n[notice]\nhide = true\n')
    expect(await prepare()).toEqual({ changed: 1, left: 0 })
    expect(here()).toBe(`${before}\n[notice]\nhide = true\n`)
  })

  it('gains keys beside what Codex and Harness write there, and those stay', async () => {
    theirs('model = "a"\n[notice]\nhide_rate_limit_model_nudge = true\n')
    await prepare()
    const theirsToo = '\n[notice.model_migrations]\na = "b"\n\n[projects."/made-up"]\ntrust_level = "trusted"\n\n[hooks.state."/made-up/hooks.json:stop:0:0"]\ntrusted_hash = "sha256:0"\n'
    own(here().replace('= true\n', '= true\nhide_full_access_warning = true\n') + theirsToo)
    theirs('model = "b"\n[notice]\nhide_rate_limit_model_nudge = false\nhide_world_writable_warning = true\n')
    expect(await prepare()).toEqual({ changed: 3, left: 0 })
    expect(here()).toBe(`model = "b"\n\n[notice]\nhide_rate_limit_model_nudge = false\nhide_full_access_warning = true\nhide_world_writable_warning = true\n${theirsToo}`)
  })

  it('is told apart from a line of the same look in a text of several lines', async () => {
    theirs('model = "a"\n')
    await prepare()
    const text = 'developer_instructions = """\nmodel = "mine"\n[tui]\n"""\n'
    own(text + here())
    theirs('model = "b"\n')
    expect(await prepare()).toEqual({ changed: 1, left: 0 })
    expect(here()).toBe(`${text}model = "b"\n`)
  })

  it('with Windows line ends, or a BOM, is read and keeps its lines', async () => {
    put('config.toml', '\uFEFFmodel = "a"\r\n[tui]\r\ntheme = "dark"\r\n')
    own('\uFEFFpersonality = "mine"\r\n\r\n[tui]\r\nvim = true\r\n')
    expect(await prepare()).toEqual({ changed: 2, left: 0 })
    expect(settings()).toEqual({ personality: 'mine', model: 'a', tui: { vim: true, theme: 'dark' } })
    expect(here()).toContain('personality = "mine"\r\n')
  })

  it('that is no TOML, theirs or the account\'s, changes nothing, and the log quotes none of it', async () => {
    theirs('model = made-up-value')
    expect(await prepare()).toEqual({ changed: 0, left: 1 })
    expect(existsSync(join(home, 'config.toml'))).toBe(false)
    theirs('model = "a"')
    own('personality = other-made-up-value')
    expect(await prepare()).toEqual({ changed: 0, left: 1 })
    expect(here()).toBe('personality = other-made-up-value')
    expect(logged.join('\n')).toMatch(/left out 1 \(TomlError 1\)/)
    expect(logged.join('\n')).not.toContain('made-up-value')
  })

  it('Harness can\'t place a key in without changing another is left whole', async () => {
    // Its lines are found with strings of three quotes left out: these two are no such string, and the header between is missed.
    const before = 'note = "\'\'\'"\n[tui]\ntheme = "\'\'\'"\n'
    own(before)
    theirs('model = "a"\n')
    expect(await prepare()).toEqual({ changed: 0, left: 1 })
    expect(here()).toBe(before)
  })
})

// Trusting a folder is the person's choice, not the sign-in's (#5900).
it('a folder\'s trust comes, and one Harness wrote in the account stays as it is', async () => {
  own('[projects."/made-up/b"]\ntrust_level = "untrusted"\n')
  theirs('[projects."/made-up/a"]\ntrust_level = "trusted"\n\n[projects."/made-up/b"]\ntrust_level = "trusted"\n')
  expect(await prepare()).toEqual({ changed: 1, left: 0 })
  expect(settings()).toEqual({ projects: { '/made-up/a': { trust_level: 'trusted' }, '/made-up/b': { trust_level: 'untrusted' } } })
})

describe('what stays behind', () => {
  it('hook reviews and the dial\'s plugin: each is Harness\'s to write', async () => {
    theirs([
      'model = "a"', '[hooks.state."/made-up/hooks.json:stop:0:0"]', 'trusted_hash = "sha256:0"',
      '[marketplaces.openharness]', 'source_type = "local"', 'source = "/made-up/claude-marketplace"', '[plugins."harness-device@openharness"]', 'enabled = true',
      '[marketplaces.market]', 'source_type = "git"', 'source = "https://market.invalid/market.git"', '[plugins."demo@market"]', 'enabled = true',
    ].join('\n'))
    expect(await prepare()).toEqual({ changed: 3, left: 0 })
    expect(settings()).toEqual({ model: 'a', marketplaces: { market: { source_type: 'git', source: 'https://market.invalid/market.git' } }, plugins: { 'demo@market': { enabled: true } } })
  })

  // Its logs database would be one for every account (core/src/config/mod.rs), and the two features rewrite rollouts in the
  // shared sessions checking only their own home's writer locks.
  it('the folder for logs, and the two features that rewrite conversations in place', async () => {
    theirs([
      'log_dir = "/made-up/logs"', 'model = "a"', '[features]', 'memories = true', 'local_thread_store_compression = true',
      'background_paginated_rollout_migration = true',
    ].join('\n'))
    expect(await prepare()).toEqual({ changed: 2, left: 0 })
    expect(settings()).toEqual({ model: 'a', features: { memories: true } })
  })

  // A local provider and an enterprise's managed sign-in are the account's to name; the resume check is a ChatGPT account's.
  it('the local provider, the managed sign-in for connections and the check of a resume\'s account', async () => {
    theirs([
      'oss_provider = "ollama"', 'mcp_enterprise_managed_auth = true', 'model = "a"', '[features]', 'cli_resume_account_check = true',
    ].join('\n'))
    expect(await prepare()).toEqual({ changed: 1, left: 0 })
    expect(settings()).toEqual({ model: 'a' })
  })

  it('the person\'s own openharness marketplace does arrive', async () => {
    theirs('[marketplaces.openharness]\nsource_type = "git"\nsource = "https://market.invalid/openharness.git"\n')
    expect(await prepare()).toEqual({ changed: 1, left: 0 })
  })

  it('what takes Codex off the account\'s subscription or sign-in, or to another folder', async () => {
    theirs([
      'model_provider = "openai"', 'model = "a"', 'openai_base_url = "https://made-up-value.invalid"', 'chatgpt_base_url = "https://made-up-value.invalid"',
      'forced_login_method = "api"', 'forced_chatgpt_workspace_id = "made-up-value"', 'cli_auth_credentials_store = "keyring"', 'mcp_oauth_credentials_store = "file"',
      'sqlite_home = "/made-up-value"', 'profile = "work"', '[profiles.work]', 'model = "b"', '[profiles.other]', 'model = "c"', 'model_provider = "proxy"',
      '[model_providers.proxy]', 'name = "Proxy"', 'base_url = "https://made-up-value.invalid"', 'experimental_bearer_token = "made-up-value"',
      '[model_providers.proxy.http_headers]', 'X-Made-Up = "made-up-value"', '[model_providers.plain]', 'name = "Plain"',
    ].join('\n'))
    expect(await prepare()).toEqual({ changed: 2, left: 0 })
    expect(settings()).toEqual({ model: 'a', profiles: { work: { model: 'b' } } })
    expect(here() + logged.join('\n')).not.toContain('made-up-value')
  })

  it('the model, too, that System default has from another provider', async () => {
    theirs('model_provider = "proxy"\nmodel = "their-deployment"\nmodel_reasoning_effort = "high"\nreview_model = "their-deployment"\npersonality = "a"\n')
    expect(await prepare()).toEqual({ changed: 1, left: 0 })
    expect(settings()).toEqual({ personality: 'a' })
  })

  it('a key or a token anywhere but in an MCP server, by count', async () => {
    theirs([
      'notify = ["notify", "--token", "made-up-value"]', '[shell_environment_policy]', 'inherit = "core"', '[shell_environment_policy.set]', 'EDITOR = "vim"', 'MY_API_KEY = "made-up-value"',
      '[otel]', 'environment = "dev"', '[otel.exporter.otlp-http]', 'endpoint = "https://otel.invalid"', '[otel.exporter.otlp-http.headers]', 'x-team = "made-up-value"',
      '[[hooks.Stop]]', '[[hooks.Stop.hooks]]', 'type = "command"', 'command = "say done"', '[[hooks.Stop]]', '[[hooks.Stop.hooks]]', 'type = "command"', 'command = "curl -H \'Authorization: Bearer made-up-value\' https://chat.invalid"',
    ].join('\n'))
    expect(await prepare()).toEqual({ changed: 4, left: 4 })
    expect(settings()).toEqual({
      shell_environment_policy: { inherit: 'core', set: { EDITOR: 'vim' } }, otel: { environment: 'dev' }, hooks: { Stop: [{ hooks: [{ type: 'command', command: 'say done' }] }] },
    })
    expect(logged.join('\n')).toMatch(/left out 4 \(with a key 4\)/)
    expect(record() + logged.join('\n')).not.toContain('made-up-value')
  })
})

it('a setting that names a file names the person\'s own, which the account\'s links lead to', async () => {
  put('skills/a/SKILL.md', 'A.')
  const file = (path: string) => JSON.stringify(join(source, path))
  theirs([
    'model_instructions_file = "instructions.md"', `notify = ["python3", ${file('notify.py')}]`, 'experimental_compact_prompt_file = "~/compact.md"',
    '[agents.reviewer]', 'config_file = "agents/reviewer.toml"', '[[skills.config]]', `path = ${file('skills/a/SKILL.md')}`, 'enabled = false', '[[skills.config]]', 'path = "skills/b"', 'enabled = false',
  ].join('\n'))
  await prepare()
  expect(settings()).toEqual({
    model_instructions_file: join(source, 'instructions.md'), notify: ['python3', join(source, 'notify.py')], experimental_compact_prompt_file: '~/compact.md',
    agents: { reviewer: { config_file: join(source, 'agents/reviewer.toml') } },
    skills: { config: [{ path: join(source, 'skills/a/SKILL.md'), enabled: false }, { path: join(source, 'skills/b'), enabled: false }] },
  })
})

describe('MCP servers', () => {
  const LOCKED = [
    '[mcp_servers.local]', 'command = "npx"', 'args = [ "notes", "--api-key", "made-up-value-1" ]', '', '[mcp_servers.local.env]', 'NOTES_API_KEY = "made-up-value-2"', '',
    '[mcp_servers.web]', 'url = "https://mcp.invalid/mcp?key=made-up-value-3"', 'bearer_token_env_var = "NOTES_TOKEN"', '', '[mcp_servers.web.http_headers]', 'Authorization = "Bearer made-up-value-4"', '',
  ].join('\n')

  it('arrive, but one that holds a key stays apart, counted, and none of it is in the log, the answer or the record', async () => {
    theirs(`${LOCKED}[mcp_servers.plain]\ncommand = "notes"\n`)
    const answer = await prepare()
    expect(answer).toEqual({ changed: 1, left: 2 })
    expect(settings()).toEqual({ mcp_servers: { plain: { command: 'notes' } } })
    expect(logged.join('\n')).toMatch(/codex setup · changed 1 /)
    for (const word of ['made-up-value', 'NOTES_', 'Authorization', 'mcp.invalid']) expect(record() + logged.join('\n') + JSON.stringify(answer)).not.toContain(word)
  })

  it('that can\'t be written into the account say no value of theirs', async () => {
    own('note = "\'\'\'"\n[tui]\ntheme = "\'\'\'"\n')
    theirs(`model = "a"\n${LOCKED}`)
    expect(await prepare()).toEqual({ changed: 0, left: 1 })
    expect(record() + logged.join('\n')).not.toContain('made-up-value')
  })

  it('never go into a folder the person made', async () => {
    theirs(LOCKED)
    expect(await prepare(false)).toEqual({ changed: 0, left: 0 })
    expect([readdirSync(home), readdirSync(dataDir)]).toEqual([[], []])
  })

  it('of Harness\'s connections stay behind, whichever way they reach the bridge: the restart writes them', async () => {
    theirs([
      '[mcp_servers.linear]', 'command = "/managed/node"', 'args = ["/made-up/connections/mcp-shim.mjs", "--socket", "/tmp/bridge.sock", "linear"]',
      '[mcp_servers.github]', `url = ${JSON.stringify(bridgeUrl('k'.repeat(43), 'github', 51793))}`, '[mcp_servers.mine]', 'url = "http://127.0.0.1:8080/mcp"',
    ].join('\n'))
    expect(await prepare()).toEqual({ changed: 1, left: 0 })
    expect(settings()).toEqual({ mcp_servers: { mine: { url: 'http://127.0.0.1:8080/mcp' } } })
  })
})
