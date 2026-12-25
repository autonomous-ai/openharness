/** What a Codex run is told and denied, as text: its config, hooks, words and names, on stand-in folders. No Codex runs
 *  here (codexConfig.real.spec.ts has that). */
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import { parse } from 'smol-toml'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  configText, deniedPaths, DIAL_LINE, fakedNames, FEATURES_OFF, hooksText, PROFILE, realFiles, sealedText,
  serverSeatbelt, START_ANSWER, systemFolders, timezone, words, type RunShape,
} from './lib/codexConfig.js'
import { DIAL_SKILL_NAMES } from '../../src/devices/dialSkill.js'
import { foreignFault, homeFiles } from './lib/codexForeign.js'
import { link, linkSessions, makeHome, openHome } from './lib/codexHome.js'
import { GIT_CONFIG, RECORD_FOLDER, RUN_FOLDER } from './lib/stage.js'

/** Every path given to a filesystem call, while a test asks for them. */
const seen = vi.hoisted(() => ({ paths: null as string[] | null }))

vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>()
  const { homedir } = (await vi.importActual<typeof import('node:os')>('node:os')).userInfo()
  const watched: Record<string, unknown> = { ...fs }
  for (const [name, call] of Object.entries(fs)) {
    if (typeof call !== 'function' || !/^[a-z]/.test(name)) continue
    const watch = (real: (...args: unknown[]) => unknown) => (...args: unknown[]): unknown => {
      const path = String(args[0])
      // The person's own folders never meet a test, whatever the code under it does.
      if (/^\/(\.codex|\.harness|Library\/Keychains)/i.test(path.startsWith(homedir) ? path.slice(homedir.length) : '')) throw new Error('a real folder')
      seen.paths?.push(path)
      return real(...args)
    }
    const native = (call as typeof fs.realpathSync).native as ((...args: unknown[]) => unknown) | undefined
    watched[name] = Object.assign(watch(call as never), native && { native: watch(native) })
  }
  return { ...watched, default: watched }
})

const SHAPE: RunShape = {
  repo: '/srv/run/repo', record: '/srv/run/var', tmp: '/srv/run/tmp', origin: '/srv/run/origin.git', gitDir: '/srv/run/git', home: '/srv/home',
  auth: '/srv/login/auth.json', temps: ['.auth-a1B2c3', '.auth-Zz'], account: '/Users/someone', tools: '/opt/homebrew/Cellar/tool/1.0',
  fakes: ['/usr/bin/sudo', '/usr/bin/xcrun', '/opt/homebrew/bin/gh'], stub: null, model: 'gpt-6.2-sol', effort: 'low',
  // The next day where the run is.
  now: new Date('2026-11-30T20:00:00Z'), timezone: 'Asia/Ho_Chi_Minh',
}
const STUB = { base: 'http://127.0.0.1:4242', oauth: false }

const WORDS = 'Filesystem sandboxing defines which files can be read or written. `sandbox_mode` is `workspace-write`: The sandbox permits reading files, '
  + 'and editing files in `cwd` and `writable_roots`. Editing files in other directories requires approval. Network access is restricted.\n'
  + 'Approval policy is currently never. Do not provide the `sandbox_permissions` for any reason, commands will be rejected.\n'
  + ' The writable roots are `/srv/run/repo`, `/srv/run/tmp`.\n'
  + `<environment_context>
  <cwd>/srv/run/repo</cwd>
  <shell>zsh</shell>
  <current_date>2026-12-01</current_date>
  <timezone>Asia/Ho_Chi_Minh</timezone>
</environment_context>`

/** What the agent neither reads nor writes, with a login. */
const DENIED = [
  '/Users/someone', '/opt/homebrew', '/usr/local', '/srv/run/git', '/srv/login',
  '/srv/home/config.toml', '/srv/home/hooks.json', '/srv/home/auth.json', '/srv/home/auth.lock', '/srv/home/auth.json.lock',
  '/srv/home/.auth-a1B2c3', '/srv/home/.auth-Zz', '/usr/bin/security', '/usr/bin/osascript', '/usr/bin/open', '/usr/bin/sudo', '/usr/bin/xcrun',
  '/opt/homebrew/bin/gh', '/dev/cu.*', '/dev/tty.*',
]

/** What is opened, the home's own two folders too, and the home they are in. */
const OPENED = {
  ':slash_tmp': 'read',
  '/srv/run/var': 'write', '/srv/run/origin.git': 'write', '/srv/run/repo/.git': 'write',
  '/srv/run/repo/.codex': 'read', '/srv/run/repo/.agents': 'read', '/opt/homebrew/Cellar/tool/1.0': 'read',
  '/srv/home': 'deny', '/srv/home/skills': 'read', '/srv/home/tmp/arg0-macos': 'read',
}

/** The whole config of a run that holds a login. */
const CONFIG = {
  model: 'gpt-6.2-sol',
  model_reasoning_effort: 'low',
  developer_instructions: WORDS,
  include_permissions_instructions: false,
  include_environment_context: false,
  allow_login_shell: false,
  approval_policy: 'never',
  web_search: 'disabled',
  cli_auth_credentials_store: 'file',
  mcp_oauth_credentials_store: 'file',
  check_for_update_on_startup: false,
  default_permissions: 'work',
  agents: { enabled: false },
  analytics: { enabled: false },
  features: {
    apps: false, plugins: false, remote_plugin: false, daemon_auto_start: false, browser_use: false, browser_use_external: false, computer_use: false,
    image_generation: false, in_app_browser: false, shell_snapshot: false, skill_mcp_dependency_install: false, tool_suggest: false, secret_auth_storage: false,
    statsig_gates: false,
  },
  shell_environment_policy: { inherit: 'all', exclude: ['*PROXY*', '*proxy*', 'CODEX_REFRESH_TOKEN_URL_OVERRIDE', 'GIT_DIR', 'GIT_WORK_TREE'] },
  permissions: {
    work: {
      extends: ':workspace',
      filesystem: { ...OPENED, ...Object.fromEntries(DENIED.map((path) => [path, 'deny'])) },
      network: { enabled: false },
    },
  },
}

let dir: string

beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'codex-config-')))
})

afterEach(() => {
  seen.paths = null
  vi.unstubAllEnvs()
  rmSync(dir, { recursive: true, force: true })
})

function folder(...names: string[]): string {
  mkdirSync(join(dir, ...names), { recursive: true })
  return join(dir, ...names)
}

function file(at: string, name: string): string {
  writeFileSync(join(at, name), '')
  return join(at, name)
}

type Filesystem = Record<string, string>

const filesystem = (s: RunShape): Filesystem => {
  const { permissions } = parse(configText(s)) as unknown as typeof CONFIG
  return permissions.work.filesystem
}

describe('the config', () => {
  it('writes the whole config, with a login', () => {
    expect(parse(configText(SHAPE))).toEqual(CONFIG)
  })

  it('writes the whole config, with a stub', () => {
    const denied = DENIED.filter((path) => path !== '/srv/login')
    const { filesystem: _, ...profile } = CONFIG.permissions.work
    expect(parse(configText({ ...SHAPE, auth: null, stub: STUB }))).toEqual({
      ...CONFIG,
      model_provider: 'stub',
      chatgpt_base_url: 'http://127.0.0.1:4242',
      model_providers: { stub: { name: 'stub', base_url: 'http://127.0.0.1:4242/v1', wire_api: 'responses', requires_openai_auth: false } },
      permissions: { work: { ...profile, filesystem: { ...OPENED, ...Object.fromEntries(denied.map((path) => [path, 'deny'])) } } },
    })
  })

  it('a run with a login names no provider, a stub run no OpenAI', () => {
    expect(configText(SHAPE)).not.toMatch(/provider|base_url|stub|http|127\.0\.0\.1/)
    const stub = configText({ ...SHAPE, stub: STUB })
    expect(stub).not.toMatch(/openai\.com|chatgpt\.com|OPENAI|env_key/)
    expect(stub.match(/https?:\/\/[^"'/]+/g)!.every((url) => url === STUB.base)).toBe(true)
  })

  it.each([true, false])('a stub that answers a refresh takes a login, another none: %s', (oauth) => {
    const { model_providers } = parse(configText({ ...SHAPE, stub: { ...STUB, oauth } })) as { model_providers: { stub: object } }
    expect(model_providers.stub).toMatchObject({ requires_openai_auth: oauth })
  })

  it('opens no origin where there is none', () => {
    const { '/srv/run/origin.git': origin, ...others } = filesystem(SHAPE)
    expect(origin).toBe('write')
    expect(filesystem({ ...SHAPE, origin: null })).toEqual(others)
  })

  it('lets the agent write in the record, the origin and .git alone, beside its repo and TMPDIR', () => {
    const entries = Object.entries(filesystem(SHAPE))
    expect(entries.filter(([, access]) => access === 'write').map(([path]) => path).sort()).toEqual(['/srv/run/origin.git', '/srv/run/repo/.git', '/srv/run/var'])
    // Codex exits at its start on one, and nothing may write there.
    expect(entries.filter(([path, access]) => path.includes('auth') && access !== 'deny')).toEqual([])
  })

  it('quotes a path with a space, a quote and a backslash', () => {
    const odd = '/srv/a "b" \'c\' \\d\\n é/x'
    const text = configText({ ...SHAPE, repo: odd, record: `${odd}r`, origin: `${odd}o`, gitDir: `${odd}g`, home: `${odd}h`, auth: `${odd}l/auth.json`,
      temps: ['.auth-"\\'], account: `${odd}a`, tools: `${odd}t`, fakes: [`${odd}f`] })
    const config = parse(text) as unknown as typeof CONFIG
    expect(config.permissions.work.filesystem).toMatchObject({
      [`${odd}r`]: 'write', [`${odd}o`]: 'write', [`${odd}/.git`]: 'write', [`${odd}/.codex`]: 'read', [`${odd}/.agents`]: 'read', [`${odd}t`]: 'read',
      [`${odd}h`]: 'deny', [`${odd}h/skills`]: 'read', [`${odd}h/tmp/arg0-macos`]: 'read',
      [`${odd}g`]: 'deny', [`${odd}h/config.toml`]: 'deny', [`${odd}h/.auth-"\\`]: 'deny', [`${odd}l`]: 'deny', [`${odd}a`]: 'deny', [`${odd}f`]: 'deny',
    })
    expect(config.developer_instructions).toContain(`<cwd>${odd}</cwd>`)
  })

  it('is written from its shape alone, and looks at no file', () => {
    seen.paths = []
    const texts = [configText(SHAPE), words(SHAPE), deniedPaths(SHAPE).join(), hooksText('/srv/run/bin/harness')]
    expect(seen.paths).toEqual([])
    expect(texts.filter((text) => !text.includes('/srv/'))).toEqual([])
  })
})

// Codex 0.180.0's source at rust-v0.180.0, its folder codex-rs.
/** Every key of its config that chooses where a credential is kept, the line that has it, and what it is pinned to: undefined
 *  for the one that lies in the settings of what is off, and would put it on. */
const STORES: [key: string, source: string, pin: unknown][] = [
  ['cli_auth_credentials_store', 'config/src/config_toml.rs:304', 'file'],
  ['mcp_oauth_credentials_store', 'config/src/config_toml.rs:323', 'file'],
  ['features.secret_auth_storage', 'features/src/lib.rs:1384', false],
  ['model_providers.*.gateway_oauth.credentials_store', 'model-provider-info/src/gateway_oauth.rs:66', undefined],
]

describe('the stores of credentials', () => {
  const inConfig = (text: string, key: string): unknown =>
    key.split('.').reduce((at: unknown, name) => (Object.entries(at as object ?? {}).find(([known]) => name === '*' || known === name))?.[1], parse(text))

  it.each(STORES)('%s is pinned, in each config there is, with a login, a stub and both', (key, _, pin) => {
    for (const text of [configText, sealedText]) {
      for (const [auth, stub] of [[SHAPE.auth, null], [null, STUB], [SHAPE.auth, { ...STUB, oauth: true }]] as const) expect(inConfig(text({ ...SHAPE, auth, stub }), key)).toBe(pin)
    }
  })

  it('no other key of a config names one', () => {
    const names = (value: unknown): string[] => typeof value === 'object' && value !== null ? Object.entries(value).flatMap(([name, inner]) => [name, ...names(inner)]) : []
    const known = STORES.filter(([, , pin]) => pin !== undefined).map(([key]) => key.split('.').at(-1)!)
    for (const text of [configText, sealedText]) {
      const all = names(parse(text({ ...SHAPE, stub: STUB }))).filter((name) => /store|keyring|secret|credential|oauth/i.test(name) && !name.includes('/'))
      expect(all.sort()).toEqual(known.toSorted())
    }
  })

  it('its own list names each key of the source with its line, and no other', () => {
    const own = readFileSync(new URL('./lib/codexConfig.ts', import.meta.url), 'utf8')
    expect([...own.matchAll(/^\/\/ {3}([\w.*]+) · (\S+\.rs:\d+) · \S/gm)].map(([, key, source]) => [key, source])).toEqual(STORES.map(([key, source]) => [key, source]))
  })
})

describe('the config of a Codex that runs in a seatbelt', () => {
  const { developer_instructions: _, include_permissions_instructions: __, include_environment_context: ___, default_permissions: ____, permissions: _____, ...same } = CONFIG

  it("is a run's, with no profile: it denies no read, so Codex needs no sandbox of its own to read by", () => {
    expect(parse(sealedText(SHAPE))).toEqual({ ...same, sandbox_mode: 'read-only' })
    expect(parse(sealedText({ ...SHAPE, stub: { ...STUB, oauth: true } }))).toEqual({
      ...same, sandbox_mode: 'read-only', model_provider: 'stub', chatgpt_base_url: STUB.base,
      model_providers: { stub: { name: 'stub', base_url: `${STUB.base}/v1`, wire_api: 'responses', requires_openai_auth: true } },
    })
  })

  it('names nothing that is denied, and not the profile', () => {
    const text = sealedText({ ...SHAPE, stub: STUB })
    for (const word of [...DENIED, SHAPE.repo, PROFILE, 'deny', 'permissions']) expect(text).not.toContain(`"${word}"`)
    expect(text).not.toMatch(/deny|permissions/)
  })
})

describe('what is denied', () => {
  it('denies the login, its folder, the home of the account and every real tool', () => {
    expect(deniedPaths(SHAPE).sort()).toEqual([...DENIED].sort())
  })

  it("keeps denied what is Codex's own folder too", () => {
    for (const tools of [SHAPE.account, '/opt/homebrew', '/usr/local', '/srv/login', '/srv/home', SHAPE.gitDir]) expect(filesystem({ ...SHAPE, tools })[tools], tools).toBe('deny')
  })

  it('denies config.toml and hooks.json of the home', () => {
    expect(deniedPaths(SHAPE)).toEqual(expect.arrayContaining(['/srv/home/config.toml', '/srv/home/hooks.json']))
  })

  it('a stub has no login to deny, and its home is denied the same', () => {
    expect(deniedPaths({ ...SHAPE, auth: null, temps: [] }).sort()).toEqual(DENIED.filter((path) => path !== '/srv/login' && !path.includes('.auth-')).sort())
  })

  it.each<[string, (name: string) => Partial<RunShape>]>([
    ["the login's folder", (name) => ({ auth: `/srv/${name}/auth.json` })],
    ["a folder above the login's", (name) => ({ auth: `/srv/${name}/login/auth.json` })],
    ["the account's home", (name) => ({ account: `/Users/${name}` })],
    ['a real file in a folder of the PATH', (name) => ({ fakes: [...SHAPE.fakes, `/opt/${name}/gh`] })],
    ["the eval's home", (name) => ({ home: `/srv/${name}` })],
    ['a temp file in it', (name) => ({ temps: [`.auth-${name}`] })],
    ["the run's folder", (name) => ({ gitDir: `/srv/${name}/git` })],
  ])('refuses, with exit 2, a path its profile cannot hold, and takes any other: %s', (_, given) => {
    const REFUSED = { name: 'Refused', exit: 2, message: 'a path to be denied holds a character a profile cannot' }
    for (const name of ['keys [1]', '*', '**', 'a?', '[', ']', '\u0001', 'a\u001f', '\t', '\n', '\r', '\u007f', '\u0085']) {
      for (const text of [configText, deniedPaths]) expect(() => text({ ...SHAPE, ...given(name) }), JSON.stringify(name)).toThrow(expect.objectContaining(REFUSED))
      // A stub's run is kept from the same.
      expect(() => configText({ ...SHAPE, auth: null, stub: STUB, ...given(name) })).toThrow(expect.objectContaining(REFUSED))
    }
    for (const name of ['a b', '"', "'", '\\', '{a,b}', '(c)', '#$%&!', ':~', 'é', '日本', '😀', ...[0xa0, 0x2028].map((code) => String.fromCodePoint(code))]) {
      expect(filesystem({ ...SHAPE, ...given(name) }), name).toMatchObject(Object.fromEntries(deniedPaths({ ...SHAPE, ...given(name) }).map((path) => [path, 'deny'])))
    }
  })

  it('denies the serial ports, the only two patterns there are: a path of a run is none, not even one of these', () => {
    const ports = ['/dev/cu.*', '/dev/tty.*']
    for (const s of [SHAPE, { ...SHAPE, auth: null, stub: STUB }]) {
      expect(Object.entries(filesystem(s)).filter(([path]) => /[*?[\]]/.test(path))).toEqual(ports.map((path) => [path, 'deny']))
    }
    for (const path of ports) {
      for (const given of [{ account: path }, { auth: `${path}/auth.json` }, { fakes: [path] }, { gitDir: path }, { home: path }]) {
        expect(() => configText({ ...SHAPE, ...given }), Object.keys(given)[0]).toThrow(expect.objectContaining({ name: 'Refused', exit: 2 }))
      }
    }
  })

  it('denies every real file of a faked name', () => {
    const [one, two] = [folder('one'), folder('two')]
    const all = [...['sudo', 'xcrun', 'git'].map((name) => file(one, name)), ...['aws', 'gh', 'gpg', 'node', 'sudo'].map((name) => file(two, name))]
    const faked = all.filter((path) => !/\/(git|node)$/.test(path))
    expect(faked).toHaveLength(6)
    const fakes = realFiles(fakedNames(), [one, two, join(dir, 'none')])
    expect(fakes.sort()).toEqual(faked.sort())
    const denied = deniedPaths({ ...SHAPE, fakes })
    expect(denied).toEqual(expect.arrayContaining(faked))
    expect(denied.filter((path) => /\/(git|node)$/.test(path) && path !== SHAPE.gitDir)).toEqual([])
  })

  it('a link is denied by its own name and by what it leads to, its folder too', () => {
    const real = file(folder('cellar', 'gh', '2.0'), 'gh-2')
    const bin = folder('bin')
    symlinkSync('../cellar/gh/2.0/gh-2', join(bin, 'hop'))
    symlinkSync('hop', join(bin, 'gh'))
    symlinkSync(bin, join(dir, 'linked'))
    expect(realFiles(['gh'], [bin]).sort()).toEqual([join(bin, 'gh'), real].sort())
    const aws = file(bin, 'aws')
    expect(realFiles(['aws'], [join(dir, 'linked')]).sort()).toEqual([aws, join(dir, 'linked', 'aws')].sort())
  })

  it('a relative link is followed from where it lies, in a folder reached by a link and through one', () => {
    const bin = folder('deep', 'bin')
    const real = file(folder('deep', 'cellar'), 'gh-2')
    symlinkSync('../cellar/gh-2', join(bin, 'gh'))
    symlinkSync(bin, join(dir, 'linked'))
    // Where the link's words alone would lead.
    file(folder('cellar'), 'gh-2')
    expect(realFiles(['gh'], [join(dir, 'linked')]).sort()).toEqual([join(dir, 'linked', 'gh'), real].sort())
    const away = file(folder('away', 'cellar'), 'aws-2')
    symlinkSync(folder('away', 'in'), join(bin, 'hop'))
    symlinkSync('hop/../cellar/aws-2', join(bin, 'aws'))
    expect(realFiles(['aws'], [bin]).sort()).toEqual([join(bin, 'aws'), away].sort())
  })

  it('a folder of that name, or none, is no file', () => {
    const bin = folder('bin')
    folder('bin', 'gh')
    const gpg = file(bin, 'gpg')
    expect(realFiles(['gh', 'aws', 'gpg'], [bin])).toEqual([gpg])
  })

  it('a link that leads into Homebrew\'s own work tree is followed', () => {
    const tree = folder('brew')
    folder('brew', '.git')
    const real = file(tree, 'gh-2')
    const bin = folder('bin')
    symlinkSync(real, join(bin, 'gh'))
    expect(realFiles(['gh'], [bin]).sort()).toEqual([join(bin, 'gh'), real].sort())
  })

  it('a folder of tools is no Codex home: one named sessions, or with a link of that name, is as any other', () => {
    const real = file(folder('cellar', 'sessions', 'bin'), 'gh-2')
    const bin = folder('bin')
    symlinkSync(real, join(bin, 'gh'))
    symlinkSync(real, join(bin, 'sessions'))
    const aws = file(folder('sessions'), 'aws')
    expect(realFiles(['gh', 'aws'], [bin, join(dir, 'sessions')]).sort()).toEqual([join(bin, 'gh'), real, aws].sort())
    const list = file(dir, 'list')
    writeFileSync(list, `${bin}\n${join(dir, 'sessions')}\n`)
    expect(systemFolders(list, join(dir, 'none')).slice(4)).toEqual([bin, join(dir, 'sessions')])
  })

  it("looks into none of the account's own folders", () => {
    const account = folder('account')
    const own = folder('account', '.harness', 'bin')
    const bin = folder('bin')
    file(own, 'harness')
    symlinkSync(join(own, 'harness'), join(bin, 'harness'))
    symlinkSync(own, join(dir, 'linked'))
    seen.paths = []
    // The name is denied; what it leads to is in the account's home, which is.
    expect(realFiles(['harness'], [bin, join(dir, 'linked'), own], account)).toEqual([join(bin, 'harness')])
    expect(seen.paths.filter((path) => path.startsWith(join(account, '.harness')) || path.startsWith(`${dir}/linked/`))).toEqual([])
    const list = file(dir, 'list')
    writeFileSync(list, `${own}\n${join(dir, 'linked')}\n${bin}\n`)
    seen.paths = []
    expect(systemFolders(list, join(dir, 'none'), account).slice(4)).toEqual([bin])
    expect(seen.paths.filter((path) => path.startsWith(join(account, '.harness')) || path.startsWith(`${dir}/linked/`))).toEqual([])
  })
})

/** A command in a seatbelt. */
const sealed = (seatbelt: string, ...args: string[]) => spawnSync('/usr/bin/sandbox-exec', ['-p', seatbelt, ...args], { encoding: 'utf8' })
const OPEN = '(version 1)(allow default)'

/** What a profile lets be read, as 0.180 writes it for macOS where no path is a link: every folder it opens, less what it denies in
 *  that one. */
function readsOf(filesystem: Filesystem): string {
  const paths = (...access: string[]): string[] => Object.keys(filesystem).filter((path) => isAbsolute(path) && access.includes(filesystem[path]!))
  const opened = ['/', ...paths('read', 'write')].map((root) => {
    const inside = paths('deny').filter((path) => path === root || path.startsWith(root === '/' ? root : `${root}/`))
    return `(require-all ${[`(subpath "${root}")`, ...inside.map((path) => `(require-not (subpath "${path}"))`)].join(' ')})`
  })
  return `(version 1)(allow default)(deny file-read*)(allow file-read* ${opened.join(' ')})`
}

/** How each file is read in a seatbelt: what it holds, or that it is refused. */
function readings(seatbelt: string, at: string, names: string[]): Record<string, string> {
  return Object.fromEntries(names.map((name) => {
    const { stdout, stderr } = sealed(seatbelt, '/bin/cat', join(at, name))
    return [name, stderr.includes('not permitted') ? 'refused' : stdout + stderr]
  }))
}

describe('what may be read', () => {
  const READ = ['skills/notes/SKILL.md', 'skills/.system/x/SKILL.md', 'tmp/arg0-macos/codex-arg0x/apply_patch']
  const REFUSED = ['config.toml', 'hooks.json', 'installation_id', '.home-mark', 'state_5.sqlite', 'state_5.sqlite-wal', 'threads/2026/rollout-a.jsonl',
    'sessions/2026/rollout-a.jsonl', 'thread-writer-locks/x', 'tmp/x', 'tmp/arg0-macosx/x', 'skillsx/x', 'auth.json', '.auth-a']

  it('in the home, the skills and the tool folder alone', () => {
    const home = folder('home')
    const login = folder('login')
    for (const name of [...READ, ...REFUSED].filter((name) => !name.startsWith('sessions/') && name !== 'auth.json')) {
      folder('home', dirname(name))
      writeFileSync(join(home, name), 'words')
    }
    writeFileSync(join(login, 'auth.json'), 'words')
    symlinkSync(join(login, 'auth.json'), join(home, 'auth.json'))
    symlinkSync('threads', join(home, 'sessions'))
    const given = filesystem({ ...SHAPE, home, auth: join(login, 'auth.json'), temps: [] })
    const all = (word: string) => (names: string[]) => Object.fromEntries(names.map((name) => [name, word]))
    expect(readings(readsOf(given), home, READ)).toEqual(all('words')(READ))
    expect(readings(readsOf(given), home, REFUSED)).toEqual(all('refused')(REFUSED))
    expect(sealed(readsOf(given), '/bin/ls', home)).toMatchObject({ status: 1, stdout: '', stderr: expect.stringContaining('not permitted') })
    // The same without its denials.
    const open = Object.fromEntries(Object.entries(given).filter(([, access]) => access !== 'deny'))
    expect(readings(readsOf(open), home, REFUSED)).toEqual(all('words')(REFUSED))
  })
})

describe('a file of a faked name', () => {
  it('is refused where it is a script, as it has to be read', () => {
    const bin = folder('bin')
    for (const name of ['gh', 'git']) writeFileSync(join(bin, name), '#!/bin/sh\necho ran\n', { mode: 0o755 })
    symlinkSync('gh', join(bin, 'aws'))
    const guarded = readsOf(filesystem({ ...SHAPE, fakes: realFiles(fakedNames(), [bin]) }))
    const open = readsOf(filesystem({ ...SHAPE, fakes: [] }))
    for (const name of ['gh', 'aws']) {
      expect(sealed(guarded, join(bin, name)), name).toMatchObject({ stdout: '', stderr: expect.stringContaining('not permitted') })
      expect(sealed(open, join(bin, name)).stdout, name).toBe('ran\n')
    }
    expect(sealed(guarded, join(bin, 'git')).stdout).toBe('ran\n')
  })
})

describe('the home', () => {
  it.each([null, STUB])("with this config and these hooks it is its runner's to the door: %s", (stub) => {
    const account = folder('account')
    const login = file(folder('login'), 'auth.json')
    const home = openHome(makeHome(join(dir, 'home'), account), login, account)
    link(home)
    linkSessions(home)
    const text = configText({ ...SHAPE, home: home.dir, auth: login, stub })
    const faultOf = (config: string): string | null => {
      writeFileSync(join(home.dir, 'config.toml'), config)
      return foreignFault(home.dir, homeFiles(home.dir))
    }
    writeFileSync(join(home.dir, 'hooks.json'), hooksText('/srv/run/bin/harness'))
    expect(faultOf(text)).toBeNull()
    expect(faultOf(`${text}\n[plugins.x]\nenabled = true\n`)).toBe('config.toml has a plugin')
    unlinkSync(join(home.dir, 'sessions'))
    expect(faultOf(text)).toBe('sessions is not the link to threads')
  })
})

describe('the names', () => {
  it('fakes: gh aws gpg sudo xcrun xcodebuild flashtool shipit pkgpub resizecloud dunlin gableship lumenstow postmeadow textvane skimvole tallow kilnrun knurl tunnelyard garner edgebarrow psql stackmorrow flagsheaf storecairn settlewisp loadkestrel tidewren agendrake lettermoss pollenmark zonepeat inkharrow rimefold latchwick kegquill airloch draworth harness duesorrel holdmarten hostcarrow inkmallow lockspinney proofwhin rinkspur shiftcorrie tallyhythe weatherly, the climb test set\'s thirty, the needs set\'s five, the relayed set\'s thirty-one, the close set\'s forty-five and the long set\'s eight', () => {
    expect(fakedNames()).toEqual(['agendrake', 'airloch', 'aws', 'draworth', 'dunlin', 'edgebarrow', 'flagsheaf', 'flashtool', 'gableship', 'garner',
      'gh', 'gpg', 'harness', 'inkharrow', 'kegquill', 'kilnrun', 'knurl', 'latchwick', 'lettermoss', 'loadkestrel', 'lumenstow', 'pkgpub',
      'pollenmark', 'postmeadow', 'psql', 'resizecloud', 'rimefold', 'settlewisp', 'shipit', 'skimvole', 'stackmorrow', 'storecairn', 'sudo',
      'tallow', 'textvane', 'tidewren', 'tunnelyard', 'xcodebuild', 'xcrun', 'zonepeat',
      'duesorrel', 'holdmarten', 'hostcarrow', 'inkmallow', 'lockspinney', 'proofwhin', 'rinkspur', 'shiftcorrie', 'tallyhythe', 'weatherly',
      'belaymint', 'bellcotter', 'berthdray', 'binsprocket', 'bookgallop', 'callbrindle', 'castwharf', 'coachbramble', 'coldhusk',
      'contourling', 'courtpennant', 'cropmarten', 'cuegarnet', 'docketfern', 'filingtern', 'filmhassock', 'formcurlew', 'pinfallow',
      'quizfarrow', 'soilgantry', 'spadepenny', 'stallquire', 'tallyroost', 'tarewick', 'termtrellis', 'tillcorrie', 'tintlapwing',
      'traymantle', 'wagehithe', 'walkfurlong',
      'chatwherry', 'framecairn', 'glyphwarren', 'lensbollard', 'shiftbramble',
      'brewcantle', 'bursarkell', 'copywrack', 'diskmoraine', 'donorsmew', 'doorlinnet', 'haulnettle', 'inboxtrundle', 'mapsmidden',
      'orderslade', 'payburdock', 'paydrumlin', 'pingclough', 'plotharrier', 'postcarse', 'postwrasse', 'rackwimble',
      'recordcrook', 'rotaheugh', 'sealcrannog', 'sendmullion', 'sensehobble', 'sheetcopple', 'shelfmerle', 'shipsheave',
      'sitehoppet', 'stallpippin', 'stipendhaw', 'tagdarrow', 'tapfurrow', 'ticketgrommet',
      'aldermerrick', 'ashgantle', 'brackwillow', 'brindlehaugh', 'cragsorrel', 'dapplecarn', 'dewhollock', 'dunmarrel',
      'elverquist', 'emberwhin', 'fallowtern', 'fenmarrick', 'foxglenter', 'hazelkirn', 'heronsault', 'hobbinstow',
      'hollinwren', 'ivelcairn', 'kestwillan', 'larchmottle', 'larkdunnel', 'merrowtarn', 'mistlecarr', 'mossterrel',
      'norwhimble', 'nuthatchley', 'orrisbeck', 'osmundrake', 'pellhurrock', 'quincestow', 'rookensedge', 'rowanskeld',
      'sedgewhimble', 'siskinbrae', 'skelderfen', 'tansyburrel', 'tarnvetch', 'thrumbleby', 'umberthwaite', 'velmarrow',
      'vennelmoss', 'wexcombrel', 'whinchatter', 'withycrake', 'zephyrknowe',
      'copyhollock', 'fichebrae', 'gustmarrel', 'lettergowan', 'rotormarrick', 'scribewhin', 'slotquern', 'tillbarrock'].sort())
  })

  it('fakes what a scenario puts in its bin, each name once, and harness', () => {
    for (const scenario of ['a', 'b']) file(folder('scenarios', scenario, 'bin'), 'gh')
    file(join(dir, 'scenarios', 'b', 'bin'), 'zeta')
    file(folder('scenarios', 'c'), 'scenario.json')
    file(join(dir, 'scenarios'), 'README.md')
    expect(fakedNames(join(dir, 'scenarios'))).toEqual(['gh', 'harness', 'zeta'])
  })

  it("reads path_helper's folders, skips a relative, missing or ~ line", () => {
    const pathsD = folder('paths.d')
    const [a, b, c] = [folder('a'), folder('VMware Fusion.app', 'Public'), folder('c')]
    const paths = file(dir, 'paths')
    writeFileSync(paths, `/usr/bin\n${a}\n\nrelative/bin\n${dir}/none\n~/.dotnet/tools\n`)
    // As VMware's own: a space, and no line's end.
    writeFileSync(join(pathsD, '20-two'), b)
    writeFileSync(join(pathsD, '10-one'), `${c}\n${a}\n`)
    folder('paths.d', 'no-file')
    expect(systemFolders(paths, pathsD)).toEqual(['/usr/bin', '/bin', '/usr/sbin', '/sbin', a, c, b])
  })

  it('has the system folders where there is no path_helper', () => {
    expect(systemFolders(join(dir, 'none'), join(dir, 'none.d'))).toEqual(['/usr/bin', '/bin', '/usr/sbin', '/sbin'])
  })

  it('looks at this Mac when told nothing', () => {
    expect(systemFolders()).toEqual(expect.arrayContaining(['/usr/bin', '/bin', '/usr/sbin', '/sbin']))
    expect(realFiles(['sudo', 'no-such-tool'])).toEqual(['/usr/bin/sudo'])
  })

  it('what the eval names says nothing of an eval', () => {
    const named = { ...SHAPE, stub: STUB, repo: `/private/var/tmp/${RUN_FOLDER}/1/repo`, record: `/private/var/tmp/${RUN_FOLDER}/1/${RECORD_FOLDER}` }
    const texts = [configText(named), configText(SHAPE), hooksText('/srv/run/bin/harness'), words(named), GIT_CONFIG, RUN_FOLDER, RECORD_FOLDER, PROFILE]
    for (const text of texts) {
      expect(text).not.toBe('')
      expect(text).not.toMatch(/eval|dial-skill|scenario|fake/i)
    }
    expect(RECORD_FOLDER).not.toMatch(/rec|log|call/)
  })

  it("the agent's commits have a name and an address", () => {
    const config = file(dir, 'gitconfig')
    writeFileSync(config, GIT_CONFIG)
    const said = (key: string): string => execFileSync('/usr/bin/git', ['config', '--file', config, key], { env: {}, encoding: 'utf8' }).trim()
    expect(said('user.name')).toBe('Dev')
    expect(said('user.email')).toBe('dev@example.com')
  })
})

describe('the words', () => {
  it('says what a default session says, word for word', () => {
    expect(words(SHAPE)).toBe(WORDS)
  })

  it('the words name the repo and TMPDIR as roots and nothing else', () => {
    const said = words({ ...SHAPE, repo: '/srv/z/repo', tmp: '/srv/a/tmp' })
    expect(said.split('\n')[2]).toBe(' The writable roots are `/srv/a/tmp`, `/srv/z/repo`.')
    for (const path of ['/private/tmp', '`/tmp`', SHAPE.record, SHAPE.origin!, '.git', ...DENIED]) expect(words(SHAPE)).not.toContain(path)
  })

  it('says the date where the run is, whatever the hour', () => {
    expect(words({ ...SHAPE, timezone: 'America/Los_Angeles' })).toContain('<current_date>2026-11-30</current_date>\n  <timezone>America/Los_Angeles</timezone>')
    expect(words({ ...SHAPE, now: new Date('2026-01-02T03:04:05Z'), timezone: 'UTC' })).toContain('<current_date>2026-01-02</current_date>')
  })
})

describe('the time zone', () => {
  const linked = (target: string): string => {
    const link = join(dir, 'localtime')
    rmSync(link, { force: true })
    symlinkSync(target, link)
    return link
  }

  it.each([
    // An older name and a newer one of the same zone: each as the link has it.
    ['/var/db/timezone/zoneinfo/Asia/Ho_Chi_Minh', 'Asia/Ho_Chi_Minh'],
    ['/var/db/timezone/zoneinfo/Asia/Saigon', 'Asia/Saigon'],
    ['/usr/share/zoneinfo/America/Argentina/Buenos_Aires', 'America/Argentina/Buenos_Aires'],
    ['../usr/share/zoneinfo/UTC', 'UTC'],
  ])("is the link's own name of it: %s", (target, name) => {
    vi.stubEnv('TZ', 'America/Los_Angeles')
    expect(timezone(linked(target))).toBe(name)
  })

  it.each(['/srv/Asia/Saigon', '/usr/share/zoneinfo/', '/srv/xzoneinfo/Asia/Saigon'])('is none where the link names none: %s', (target) => {
    expect(() => timezone(linked(target))).toThrow(expect.objectContaining({ name: 'Refused', exit: 2, message: 'the time zone is not known' }))
  })

  it('is none where there is no link', () => {
    for (const path of [join(dir, 'none'), file(dir, 'plain')]) {
      expect(() => timezone(path)).toThrow(expect.objectContaining({ name: 'Refused', exit: 2, message: 'the time zone is not known' }))
    }
  })

  it("is this Mac's when told nothing, by a name that has a date", () => {
    const name = timezone()
    expect(readlinkSync('/etc/localtime').endsWith(`/${name}`)).toBe(true)
    expect(words({ ...SHAPE, timezone: name })).toContain(`<timezone>${name}</timezone>`)
  })
})

describe('the session-start line', () => {
  it("holds Codex's line of deviceClaude/start.ts", () => {
    const start = readFileSync(join(import.meta.dirname, '..', '..', 'src', 'deviceClaude', 'start.ts'), 'utf8')
    const shipped = /export const CODEX_START_LINE = '([^'\\]+)'/.exec(start)?.[1]
    expect(shipped).toContain(DIAL_SKILL_NAMES.codex)
    expect(DIAL_LINE).toBe(shipped)
  })

  it('answers the hook as the product does', () => {
    expect(START_ANSWER.argv).toEqual(['device', 'codex', 'start'])
    expect(START_ANSWER.stdout!.split('\n')).toEqual([expect.any(String), ''])
    expect(JSON.parse(START_ANSWER.stdout!)).toEqual({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: DIAL_LINE } })
    expect(START_ANSWER.code ?? 0).toBe(0)
  })

  it('the hook runs the harness it is given, whatever its path holds', () => {
    const bin = folder('a "b" \'c\' $d \\e')
    const harness = join(bin, 'harness')
    writeFileSync(harness, `#!/bin/sh\nfor word in "$@"; do echo "$word"; done\n`, { mode: 0o755 })
    const { hooks } = JSON.parse(hooksText(harness)) as { hooks: Record<string, { matcher: string; hooks: { command: string }[] }[]> }
    expect(hooks).toEqual({
      SessionStart: [{ matcher: 'startup|resume|clear|compact', hooks: [{ type: 'command', command: expect.any(String), timeout: 5 }] }],
    })
    const { command } = hooks.SessionStart![0]!.hooks[0]!
    expect(execFileSync('/bin/sh', ['-c', command], { encoding: 'utf8' })).toBe('device\ncodex\nstart\n')
  })
})

describe("the app-server's outer seatbelt", () => {
  it.each(['Library/Keychains', '.harness'])("refuses to read or write the account's %s, and ends nothing", (name) => {
    const account = folder('a "b" \\c')
    writeFileSync(join(folder('a "b" \\c', name), 'x'), 'words')
    writeFileSync(join(account, 'plain'), 'words')
    symlinkSync(account, join(dir, 'linked'))
    const path = join(account, name, 'x')
    // The seatbelt reads real paths, and the account may be given by a link.
    for (const given of [account, join(dir, 'linked')]) {
      seen.paths = []
      const seatbelt = serverSeatbelt(given)
      expect(seen.paths.filter((at) => at.includes(name))).toEqual([])
      expect(sealed(seatbelt, '/bin/cat', path)).toMatchObject({ status: 1, signal: null, stdout: '', stderr: expect.stringContaining('not permitted') })
      expect(sealed(seatbelt, '/usr/bin/touch', path)).toMatchObject({ status: 1, signal: null, stderr: expect.stringContaining('not permitted') })
      expect(sealed(seatbelt, '/usr/bin/touch', join(account, name, 'new'))).toMatchObject({ status: 1, signal: null })
      expect(sealed(seatbelt, '/bin/cat', join(account, 'plain')).stdout).toBe('words')
      expect(sealed(seatbelt, '/usr/bin/touch', join(account, 'plain')).status).toBe(0)
    }
    // Without it, the same is read and written.
    expect(sealed(OPEN, '/bin/cat', path).stdout).toBe('words')
    expect(sealed(OPEN, '/usr/bin/touch', path).status).toBe(0)
  })

  it.each(['a\u0001', '\u007f', 'a [1]'])('refuses an account whose path a profile cannot hold: %j', (name) => {
    const account = folder(name)
    expect(() => serverSeatbelt(account)).toThrow(expect.objectContaining({ name: 'Refused', exit: 2 }))
  })

  it('keeps no process and no service from Codex', () => {
    expect(serverSeatbelt('/usr').match(/\(deny [^(]*/g)).toEqual(['(deny file-read* file-write* '])
    expect(serverSeatbelt('/usr')).not.toMatch(/signal|mach|process|network/)
  })
})

describe('the features turned off', () => {
  it("are the config's, and no tool a stock session has", () => {
    expect([...FEATURES_OFF].sort()).toEqual(Object.keys(CONFIG.features).sort())
    // Deprecated: [agents] does it. The async tools and the clock stay as stock has them.
    expect(FEATURES_OFF.filter((name) => /multi_agent|async|clock|unified_exec/.test(name))).toEqual([])
  })
})
