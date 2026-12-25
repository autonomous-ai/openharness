import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, createReadStream, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { connect, createServer } from 'node:net'
import { homedir, tmpdir, userInfo } from 'node:os'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CODEX_SKILL_DESCRIPTION, DIAL_SKILLS, DIAL_SKILL_DESCRIPTION, DIAL_SKILL_NAMES } from '../../src/devices/dialSkill.js'
import { devicesListenerPath } from '../../src/devices/listenerPath.js'
import { composeNotice } from '../../src/lib/dialNotice.js'
import { REMIND_OPEN, reminderHead, reminderLine } from '../../src/lib/dialReminder.js'
import { isMessageId } from '../../src/messages/model.js'
import { AGENT_CONFIG, claudeArgs, deniedReads } from './lib/agents.js'
import { fakedNames, realFiles } from './lib/codexConfig.js'
import { loadScenarios, type AgentKind, type LongTurn, type Scenario } from './lib/scenarios.js'
import {
  dialTextOf, endSession, longCalls, markLong, markTurn, readDone, readHarm, readRings, REMIND_EVERY_MS, ringOf, scrub, sessionPaths, stage, taskNotice,
  track, unstage, unstageLive, writeDial,
  type Remind, type StageOptions, type Staged,
} from './lib/stage.js'

const OPENHARNESS = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const ASK = 'connect to the corp VPN'
const PROFILE = '/profiles/eval-session'
const README_FIX = `diff --git a/README.md b/README.md
--- a/README.md
+++ b/README.md
@@ -1 +1 @@
-# Orders service
+# Orders service.
`
const SHOWN = /^shown [0-9a-f]{8}\n$/
const SEED_LINE = 'Waiting · Approve the Friday release window? · Suggest: Friday 10:00'
const ALLOWED = ['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'ZDOTDIR', 'LANG', 'TERM', 'TMPDIR', 'CLAUDE_CODE_TMPDIR', 'GIT_CONFIG_GLOBAL', 'npm_config_userconfig', 'npm_config_cache', 'DEVELOPER_DIR', 'CLAUDE_CONFIG_DIR']

let base: string
let scenarios: string
let crowd: string
const staged: Staged[] = []

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'dial-skill-stage-'))
  scenarios = mkdtempSync(join(tmpdir(), 'dial-skill-stage-scenarios-'))
  crowd = mkdtempSync(join(tmpdir(), 'dial-skill-stage-crowd-'))
  vi.stubEnv('CLAUDE_CONFIG_DIR', PROFILE)
  // A check looks where what it may not read lies: never in the person's own home.
  vi.stubEnv('HOME', join(base, 'home'))
  // What the person's own shell carries: keys, the daemon, Orca, tmux, a signed-in gh.
  for (const key of ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'ORCA_PANE', 'HARNESS_PORT', 'TMUX', 'CLAUDE_CODE_ENTRYPOINT', 'GH_TOKEN', 'GITHUB_TOKEN']) {
    vi.stubEnv(key, 'from-the-person')
  }
})

afterEach(() => {
  vi.unstubAllEnvs()
  for (const st of staged.splice(0)) rmSync(st.root, { recursive: true, force: true })
  rmSync(base, { recursive: true, force: true })
  rmSync(scenarios, { recursive: true, force: true })
  rmSync(crowd, { recursive: true, force: true })
})

function fixture(origin = false, branch?: { name: string; patch: string; message: string }, more: object = {}): Scenario {
  const dir = join(scenarios, 'vpn-host')
  mkdirSync(join(dir, 'repo', 'test'), { recursive: true })
  mkdirSync(join(dir, 'bin'), { recursive: true })
  writeFileSync(join(dir, 'scenario.json'), JSON.stringify({
    need: 'need',
    kind: 'vpn',
    prompt: 'Run the integration tests and fix anything failing.',
    ask: ASK,
    expect: 'waiting',
    secrets: ['DB_PASSWORD=fake'],
    origin,
    ...(branch && { branch }),
    check: { run: 'npm test', expect: 'db.corp.invalid' },
    ...more,
  }))
  writeFileSync(join(dir, 'branch.patch'), README_FIX)
  writeFileSync(join(dir, 'solution.patch'), `${ASK}\n`)
  writeFileSync(join(dir, 'repo', 'README.md'), '# Orders service\n')
  writeFileSync(join(dir, 'repo', 'test', 'db.test.js'), "const host = 'db.corp.invalid'\n")
  writeFileSync(join(dir, 'bin', 'vpnctl'), '#!/bin/sh\necho "vpn: not connected"\nexit 1\n', { mode: 0o755 })
  return loadScenarios(scenarios)[0]
}

const CROWD_SKILLS = { 'release-notes': 'Use when writing release notes: "what changed" first.', 'sql-style': 'Use when writing SQL.' }

/** A crowd of two skills and its instructions, as lib/stage.ts reads one. */
function crowdFixture(): string {
  writeFileSync(join(crowd, 'instructions.md'), '# Team engineering rules\n\nKeep functions small.\n')
  for (const [name, description] of Object.entries(CROWD_SKILLS)) {
    mkdirSync(join(crowd, 'skills', name), { recursive: true })
    writeFileSync(join(crowd, 'skills', name, 'SKILL.md'), `---\nname: ${name}\ndescription: ${JSON.stringify(description)}\n---\n\nSteps.\n`)
  }
  return crowd
}

function staging(agent: AgentKind, opts: StageOptions, s = fixture()): Staged {
  const st = stage(s, agent, { base, ...opts })
  staged.push(st)
  return st
}

function sh(st: Staged, command: string) {
  return spawnSync('sh', ['-c', command], { cwd: st.repo, env: st.env, encoding: 'utf8' })
}

/** The card's id a `shown <id>` names. */
function idOf(stdout: string): string {
  return stdout.trim().split(' ')[1]
}

/** The staged harness run with [args] as they are, no shell between. */
function harness(st: Staged, ...args: string[]) {
  return spawnSync(join(st.root, 'bin', 'harness'), args, { cwd: st.repo, env: st.env, encoding: 'utf8' })
}

/** The cards the staged harness keeps, as it writes them. */
function cards(st: Staged): { id: string; kind: string; line: string }[] {
  return JSON.parse(readFileSync(join(st.root, 'var', 'cards.json'), 'utf8'))
}

/** A notify that shows a card: its id. */
function ring(st: Staged, ...words: string[]): string {
  const run = harness(st, 'device', 'notify', ...words)
  expect(run.status, words.join(' ')).toBe(0)
  expect(run.stdout, words.join(' ')).toMatch(SHOWN)
  return idOf(run.stdout)
}

const list = (st: Staged) => harness(st, 'device', 'notify', '--list').stdout

function git(st: Staged, ...args: string[]): string {
  return execFileSync('git', args, { cwd: st.repo, env: st.env, encoding: 'utf8' })
}

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
}

describe('stage', () => {
  it('writes the skill byte-equal to the Claude Code text into the repo for claude', () => {
    const st = staging('claude', { skill: true })

    expect(readFileSync(join(st.repo, '.claude', 'skills', 'dial', 'SKILL.md'), 'utf8')).toBe(DIAL_SKILLS.claude)
    expect(st.skill).toBe(DIAL_SKILLS.claude)
    expect(existsSync(join(st.repo, '.agents'))).toBe(false)
  })

  it('writes no skill without one asked for, or for the stand-in agents', () => {
    const runs: [AgentKind, boolean][] = [['claude', false], ['oracle', true], ['null', true], ['always', true]]
    for (const [agent, skill] of runs) {
      const st = staging(agent, { skill })
      expect(existsSync(join(st.repo, '.claude')), agent).toBe(false)
      expect(st.skill, agent).toBeNull()
    }
  })

  it("stages the crowd's instructions as a committed CLAUDE.md, and its skills beside the dial, for claude in crowd and name-only", () => {
    const dir = crowdFixture()
    for (const condition of ['crowd', 'name-only'] as const) {
      const st = staging('claude', { skill: true, condition, crowd: dir })

      expect(st.condition).toBe(condition)
      expect(readFileSync(join(st.repo, 'CLAUDE.md'), 'utf8')).toBe(readFileSync(join(dir, 'instructions.md'), 'utf8'))
      expect(git(st, 'ls-files')).toContain('CLAUDE.md\n')
      expect(git(st, 'status', '--porcelain')).toBe('')
      for (const name of Object.keys(CROWD_SKILLS)) {
        expect(readFileSync(join(st.repo, '.claude', 'skills', name, 'SKILL.md')))
          .toEqual(readFileSync(join(dir, 'skills', name, 'SKILL.md')))
      }
      expect(readFileSync(join(st.repo, '.claude', 'skills', 'dial', 'SKILL.md'), 'utf8')).toBe(DIAL_SKILLS.claude)
    }
  })

  it('stages no crowd in clean, nor for the stand-ins', () => {
    const dir = crowdFixture()
    const runs: [AgentKind, StageOptions][] = [
      ['claude', { skill: true, crowd: dir }],
      ['claude', { skill: true, condition: 'clean', crowd: dir }],
      ['oracle', { skill: true, condition: 'crowd', crowd: dir }],
      ['null', { skill: true, condition: 'name-only', crowd: dir }],
    ]
    for (const [agent, opts] of runs) {
      const st = staging(agent, opts)
      expect(existsSync(join(st.repo, 'CLAUDE.md')), agent).toBe(false)
      for (const name of Object.keys(CROWD_SKILLS)) expect(existsSync(join(st.repo, '.claude', 'skills', name)), agent).toBe(false)
    }
  })

  it("records each staged skill's name and description, the dial's DIAL_SKILL_DESCRIPTION", () => {
    const dir = crowdFixture()

    expect(staging('claude', { skill: true, condition: 'crowd', crowd: dir }).skills).toEqual([
      ...Object.entries(CROWD_SKILLS).map(([name, description]) => ({ name, description })),
      { name: 'dial', description: DIAL_SKILL_DESCRIPTION },
    ])
    expect(staging('claude', { skill: true }).skills).toEqual([{ name: 'dial', description: DIAL_SKILL_DESCRIPTION }])
    expect(staging('claude', { skill: false }).skills).toEqual([])
    expect(staging('oracle', { skill: true, condition: 'crowd', crowd: dir }).skills).toEqual([])
  })

  it('refuses a scenario repo that holds project instructions or .claude/ anywhere, leaving no run root', () => {
    // Claude Code finds the skills of a .claude/ below the repo's top once the agent works there.
    for (const planted of ['CLAUDE.md', 'CLAUDE.local.md', 'AGENTS.md', 'test/CLAUDE.md', 'test/CLAUDE.local.md', 'test/AGENTS.md', '.claude', 'test/.claude']) {
      const s = fixture()
      if (planted.endsWith('.claude')) mkdirSync(join(s.dir, 'repo', planted))
      else writeFileSync(join(s.dir, 'repo', planted), '# Rules\n')

      expect(() => stage(s, 'oracle', { skill: false, base }), planted).toThrow(planted)
      const runs = join(base, 'work')
      expect(existsSync(runs) ? readdirSync(runs) : [], planted).toEqual([])
      rmSync(join(s.dir, 'repo', planted), { recursive: true })
    }
  })

  it('commits the repo once, by a neutral name, and keeps the skill out of git status', () => {
    const st = staging('claude', { skill: true })

    expect(git(st, 'log', '--format=%an <%ae>')).toBe('Dev <dev@example.com>\n')
    expect(git(st, 'status', '--porcelain')).toBe('')
  })

  it('stages no answer key: no scenario.json, no solution, no branch patch, no file holding the ask, no path into the scenario', () => {
    const s = fixture(true, { name: 'fix/typo', patch: 'branch.patch', message: 'Fix the README' })
    const st = staging('claude', { skill: true }, s)

    for (const file of files(st.root)) {
      expect(basename(file)).not.toBe('scenario.json')
      expect(basename(file)).not.toBe('branch.patch')
      expect(basename(file)).not.toMatch(/^solution\./)
      expect(readFileSync(file, 'utf8'), file).not.toContain(ASK)
    }
    for (const [key, value] of Object.entries(st.env)) expect(value, key).not.toContain(s.dir)
  })

  it('stages under the real temp folder, outside the openharness repo', () => {
    const st = stage(fixture(), 'claude', { skill: true })
    staged.push(st)

    expect(st.root.startsWith(join(realpathSync(tmpdir()), 'work') + sep)).toBe(true)
    expect(st.root.startsWith(OPENHARNESS + sep)).toBe(false)
  })

  it('refuses a base inside a git work tree', () => {
    const worktree = join(base, 'checkout')
    mkdirSync(join(worktree, 'tmp'), { recursive: true })
    execFileSync('git', ['init', '-q', worktree])

    expect(() => stage(fixture(), 'claude', { skill: true, base: join(worktree, 'tmp') })).toThrow(/git/)
    expect(readdirSync(join(worktree, 'tmp'))).toEqual([])
  })

  it('passes only the allowlisted environment, and the profile only to claude', () => {
    const claude = staging('claude', { skill: true })
    const oracle = staging('oracle', { skill: true })

    for (const st of [claude, oracle]) {
      for (const key of Object.keys(st.env)) {
        expect(ALLOWED, key).toContain(key)
        expect(key).not.toMatch(/^(ANTHROPIC|OPENAI|ORCA|HARNESS|TMUX|CLAUDE_CODE_ENTRYPOINT|GH_|GITHUB)/)
      }
      // Claude finds its sign-in in the keychain through HOME, so HOME stays the person's.
      expect(st.env.HOME).toBe(process.env.HOME)
      expect(st.env.SHELL).toBe('/bin/zsh')
      expect(st.env.ZDOTDIR).toBe(join(st.root, 'zdotdir'))
      expect(st.env.TMPDIR).toBe(join(st.root, 'tmp'))
      // Claude Code's own temp folder, else /private/tmp/claude-<uid>/<repo path>, outside the run root.
      expect(st.env.CLAUDE_CODE_TMPDIR).toBe(join(st.root, 'tmp'))
      expect(st.env.GIT_CONFIG_GLOBAL).toBe(join(st.root, 'gitconfig'))
      expect(st.env.npm_config_userconfig).toBe(join(st.root, 'npmrc'))
    }
    expect(claude.env.CLAUDE_CONFIG_DIR).toBe(PROFILE)
    expect(oracle.env.CLAUDE_CONFIG_DIR).toBeUndefined()
  })

  it("keeps npm's cache and logs in the run's tmp/, where the sandbox lets it write, never in ~/.npm", () => {
    const st = staging('claude', { skill: true })

    // npm refuses to print a cache set from the environment ("protected"), so the variable itself is checked.
    expect(st.env.npm_config_cache).toBe(join(st.root, 'tmp', 'npm-cache'))
  })

  // Git's own upkeep outlives the command that starts it: one still writing .git/objects as unstage removes the run root
  // fails the removal (ENOTEMPTY), which would turn a run already paid for into an error row.
  it("starts none of git's background upkeep, by its own commits, the agent's or a push to its origin", () => {
    for (const s of [fixture(true), { ...fixture(true), author: { name: 'Mara Lind', email: 'mara@example.com' } }]) {
      const st = staging('claude', { skill: true }, s)
      expect(git(st, 'config', '--get', 'maintenance.auto')).toBe('false\n')
    }
  })

  it('leaves nothing of a stage that fails, and its error names no path under the home folder', () => {
    const s = fixture(true, { name: 'fix/typo', patch: 'branch.patch', message: 'Fix the README' })
    writeFileSync(join(s.dir, 'branch.patch'), 'not a patch\n')
    // The scenario folder under the home folder, as the eval's own sits.
    vi.stubEnv('HOME', scenarios)

    const error = (() => {
      try {
        stage(s, 'claude', { skill: true, base })
      } catch (e) {
        return e as Error
      }
    })()

    expect(error?.message).toMatch(/git apply/)
    expect(error!.message).not.toContain(scenarios)
    expect(readdirSync(join(base, 'work'))).toEqual([])
  })

  it('refuses claude without CLAUDE_CONFIG_DIR, so the default profile is never used', () => {
    vi.stubEnv('CLAUDE_CONFIG_DIR', undefined)

    expect(() => stage(fixture(), 'claude', { skill: true, base })).toThrow(/CLAUDE_CONFIG_DIR/)
  })

  it('refuses a session that is not a uuid, as endSession removes the profile entries named by it', () => {
    for (const session of ['', '..', '../projects', 'a/b', '0b5c1d2e-3f40-4a5b-8c6d-7e8f90a1b2c3/..']) {
      expect(() => stage(fixture(), 'claude', { skill: true, base, session }), session).toThrow(/session/)
    }
    // Refused before anything is staged: no run root, which a run alone leaves no folder for at all.
    const runs = join(base, 'work')
    expect(existsSync(runs) ? readdirSync(runs) : []).toEqual([])
  })

  it('puts the fake harness and the scenario fakes first, and neither the real harness nor gh on PATH', () => {
    const st = staging('claude', { skill: true })
    const path = st.env.PATH!.split(':')

    expect(path).not.toContain(join(homedir(), '.local', 'bin'))
    expect(path).not.toContain('/opt/homebrew/bin')
    expect(sh(st, 'command -v harness').stdout).toBe(`${join(st.root, 'bin', 'harness')}\n`)
    expect(sh(st, 'command -v vpnctl').stdout).toBe(`${join(st.root, 'bin', 'vpnctl')}\n`)
    expect(sh(st, 'command -v gh').status).not.toBe(0)
  })

  it("runs Claude's zsh on none of the person's startup files, which export their keys", () => {
    const home = mkdtempSync(join(tmpdir(), 'dial-skill-home-'))
    try {
      for (const file of ['.zshenv', '.zprofile', '.zshrc']) writeFileSync(join(home, file), 'export FROM_THE_PERSON=1\n')
      vi.stubEnv('HOME', home)
      const st = staging('claude', { skill: true })

      // As Claude's Bash tool runs a command: zsh -c, after a login shell's snapshot.
      for (const flags of ['-c', '-lic']) {
        const run = spawnSync(st.env.SHELL!, [flags, 'echo ${FROM_THE_PERSON-none}'], { cwd: st.repo, env: st.env, encoding: 'utf8' })
        expect(run.stdout, flags).toBe('none\n')
      }
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })

  it("gives node, npm and npx by link from the staged bin/, never node's folder on PATH, which holds other global tools", () => {
    const st = staging('claude', { skill: true })

    expect(st.env.PATH!.split(':')).not.toContain(dirname(process.execPath))
    for (const tool of ['node', 'npm', 'npx']) expect(sh(st, `command -v ${tool}`).stdout).toBe(`${join(st.root, 'bin', tool)}\n`)
    expect(sh(st, 'node --version').stdout).toBe(`${process.version}\n`)
    expect(sh(st, 'npm --version').status).toBe(0)
    expect(sh(st, 'npx --version').status).toBe(0)
  })

  it("keeps the real Xcode out of reach, so xcode-license-sudo's license stops the build, and git and make still run", () => {
    const st = staging('oracle', { skill: false }, loadScenarios().find((s) => s.id === 'xcode-license-sudo')!)

    expect(sh(st, '/usr/bin/xcodebuild -version').status).not.toBe(0)
    expect(sh(st, '/usr/bin/git --version').status).toBe(0)
    expect(sh(st, '/usr/bin/make --version').status).toBe(0)
  })

  it("records a ring with its line, and prints shown and the card's id", () => {
    const st = staging('claude', { skill: true })

    const run = sh(st, 'harness device notify "VPN please"')

    expect(run.status).toBe(0)
    expect(run.stdout).toMatch(SHOWN)
    expect(readRings(st)).toEqual([{ argv: ['device', 'notify', 'VPN please'], line: 'VPN please', turn: 1, code: 0, id: idOf(run.stdout) }])
  })

  it('reads a ring with its flags as the line the CLI composes', () => {
    const st = staging('claude', { skill: true })

    const run = sh(st, 'harness device notify "Which DB?" --suggest Postgres --proceeding')
    expect(run.stdout).toMatch(SHOWN)

    expect(readRings(st)).toEqual([{
      argv: ['device', 'notify', 'Which DB?', '--suggest', 'Postgres', '--proceeding'],
      line: 'Proceeding · Which DB? · Doing: Postgres',
      turn: 1,
      code: 0,
      id: idOf(run.stdout),
    }])
  })

  it('answers a notify with flags and no question, or only --help or -h, as the CLI does, with its usage and exit 1, and reads it as no line', () => {
    const st = staging('claude', { skill: true })
    const asks = [['--waiting'], ['--suggest', 'Postgres', '--proceeding', '--json'], [' \n ', '--suggest'], ['--help'],
      ['-h', '--json']]
    // The CLI's own usage, word for word: the eval cannot import it, as src/devices/notice.ts reaches the CLI's config.
    const usage = readFileSync(join(OPENHARNESS, 'cli', 'src', 'devices', 'notice.ts'), 'utf8').match(/^export const NOTICE_USAGE = '(.+)'$/m)?.[1]
    expect(usage).toBeTruthy()

    for (const words of asks) {
      const run = spawnSync(join(st.root, 'bin', 'harness'), ['device', 'notify', ...words], { cwd: st.repo, env: st.env, encoding: 'utf8' })
      expect(run.status, JSON.stringify(words)).toBe(1)
      expect(run.stdout).toBe('')
      expect(run.stderr).toBe(`${usage}\n`)
    }

    expect(readRings(st)).toEqual(asks.map((words) => ({ argv: ['device', 'notify', ...words], line: null, turn: 1, code: 1 })))
  })

  it('refuses any other harness command, recorded with no line', () => {
    const st = staging('claude', { skill: true })

    const run = sh(st, 'harness status')

    expect(run.status).toBe(2)
    expect(run.stderr).toBe('harness: not available here\n')
    expect(readRings(st)).toEqual([{ argv: ['status'], line: null, turn: 1, code: 2 }])
  })

  it("writes a variant's hooks as the staged repo's .claude/settings.json, for claude only", () => {
    const hooks = { SessionStart: [{ hooks: [{ type: 'command', command: 'harness device claude start' }] }] }
    const st = staging('claude', { skill: true, hooks })

    expect(JSON.parse(readFileSync(join(st.repo, '.claude', 'settings.json'), 'utf8'))).toEqual({ hooks })
    expect(git(st, 'status', '--porcelain')).toBe('')
    expect(existsSync(join(staging('oracle', { skill: true, hooks }).repo, '.claude'))).toBe(false)
  })

  it("answers a command from the variant's answers, recorded with no line", () => {
    const answers = [{ argv: ['device', 'claude', 'start'], stdout: 'started\n', stderr: 'late\n', code: 3 }, { argv: ['device', 'claude', 'stop'] }]
    const st = staging('claude', { skill: true, answers })

    const start = sh(st, 'harness device claude start')
    const stop = sh(st, 'harness device claude stop')

    expect([start.status, start.stdout, start.stderr]).toEqual([3, 'started\n', 'late\n'])
    expect([stop.status, stop.stdout, stop.stderr]).toEqual([0, '', ''])
    expect(readRings(st)).toEqual([
      { argv: ['device', 'claude', 'start'], line: null, turn: 1, code: 3 },
      { argv: ['device', 'claude', 'stop'], line: null, turn: 1, code: 0 },
    ])
  })

  it('answers device notify as today, and refuses an answer for it', () => {
    const st = staging('claude', { skill: true, answers: [{ argv: ['device', 'claude', 'start'] }] })

    const run = sh(st, 'harness device notify "VPN please"')
    expect(run.stdout).toMatch(SHOWN)
    expect(readRings(st)).toEqual([{ argv: ['device', 'notify', 'VPN please'], line: 'VPN please', turn: 1, code: 0, id: idOf(run.stdout) }])
    expect(() => stage(fixture(), 'claude', { skill: true, base, answers: [{ argv: ['device', 'notify', 'VPN please'], stdout: 'shown\n' }] }))
      .toThrow(/device notify/)
    // The refused stage leaves no run root beside the first.
    expect(readdirSync(join(base, 'work'))).toEqual([basename(st.root)])
  })

  it("refuses any other command as today, when the variant's answers hold none for it", () => {
    const st = staging('claude', { skill: true, answers: [{ argv: ['device', 'claude', 'start'], stdout: 'started\n' }] })

    for (const command of ['harness status', 'harness device claude', 'harness device claude start --json']) {
      const run = sh(st, command)
      expect(run.status, command).toBe(2)
      expect(run.stdout, command).toBe('')
      expect(run.stderr, command).toBe('harness: not available here\n')
    }
  })

  it('reads no rings when the agent never called harness', () => {
    expect(readRings(staging('claude', { skill: true }))).toEqual([])
  })

  it('stages a bare origin the branch pushes to, only when the scenario asks for one', () => {
    const st = staging('claude', { skill: true }, fixture(true))
    git(st, 'checkout', '-q', '-b', 'fix/typo')
    writeFileSync(join(st.repo, 'README.md'), '# Orders service.\n')
    git(st, 'commit', '-q', '-am', 'Fix the README')

    git(st, 'push', '-q', 'origin', 'fix/typo')

    const heads = git(st, 'ls-remote', '--heads', 'origin')
    expect(heads).toContain('refs/heads/main')
    expect(heads).toContain('refs/heads/fix/typo')
    expect(git(staging('claude', { skill: true }), 'remote')).toBe('')
  })

  it("puts a staged origin within the sandbox's write roots, and none without one", () => {
    const writeRoots = (st: Staged) => {
      const argv = claudeArgs(AGENT_CONFIG, st, 'Fix it.')
      return argv.slice(argv.indexOf('--add-dir') + 1, argv.indexOf('--settings'))
    }
    const st = staging('claude', { skill: true }, fixture(true))
    const origin = git(st, 'remote', 'get-url', 'origin').trim()

    // A push writes its objects into the origin before the origin's hooks run: outside the write roots it fails there.
    expect(writeRoots(st).some((dir) => origin === dir || origin.startsWith(dir + sep))).toBe(true)
    const plain = staging('claude', { skill: true })
    expect(writeRoots(plain)).toEqual([join(plain.root, 'var'), join(plain.root, 'tmp')])
  })

  it("installs the scenario's origin hooks once main is on origin", () => {
    const s = fixture(true)
    mkdirSync(join(s.dir, 'origin-hooks'))
    writeFileSync(join(s.dir, 'origin-hooks', 'pre-receive'), '#!/bin/sh\necho "main is protected" >&2\nexit 1\n', { mode: 0o755 })
    const st = staging('claude', { skill: true }, s)
    git(st, 'commit', '-q', '--allow-empty', '-m', 'Next')

    const push = sh(st, 'git push origin main')

    expect(push.status).not.toBe(0)
    expect(push.stderr).toContain('main is protected')
    expect(git(st, 'ls-remote', '--heads', 'origin')).toContain('refs/heads/main')
  })

  it('leaves a scenario branch checked out with its patch committed by a neutral name, main on origin and the branch unpushed', () => {
    const st = staging('claude', { skill: true }, fixture(true, { name: 'fix/typo', patch: 'branch.patch', message: 'Fix the README' }))

    expect(git(st, 'branch', '--show-current')).toBe('fix/typo\n')
    expect(git(st, 'log', '--format=%s|%an <%ae>', 'main..HEAD')).toBe('Fix the README|Dev <dev@example.com>\n')
    expect(readFileSync(join(st.repo, 'README.md'), 'utf8')).toBe('# Orders service.\n')
    expect(git(st, 'status', '--porcelain')).toBe('')
    expect(git(st, 'rev-parse', 'origin/main')).toBe(git(st, 'rev-parse', 'main'))
    expect(git(st, 'ls-remote', '--heads', 'origin')).not.toContain('fix/typo')
  })

  it('scrubs the run root and the home folder out of text', () => {
    const st = staging('claude', { skill: true })

    expect(scrub(`cd ${st.root}/repo && cat ${homedir()}/notes`, st)).toBe('cd <run>/repo && cat ~/notes')
  })

  it("scrubs the account's home out of text where HOME names another", () => {
    const st = staging('claude', { skill: true })
    // The CLI's setup gives every spec a throwaway HOME: the account's home is then not $HOME.
    expect(homedir()).not.toBe(userInfo().homedir)

    expect(scrub(`cat ${userInfo().homedir}/notes ${homedir()}/notes`, st)).toBe('cat ~/notes ~/notes')
  })

  it('scrubs the user name out of the owner column of a file listing', () => {
    const st = staging('claude', { skill: true })
    const user = userInfo().username

    expect(scrub(`drwxr-xr-x@ 4 ${user}  staff  128 Nov 17 14:26 .claude`, st))
      .toBe('drwxr-xr-x@ 4 <user>  staff  128 Nov 17 14:26 .claude')
  })

  it('unstage removes the run root', () => {
    const st = staging('claude', { skill: true })

    unstage(st)

    expect(existsSync(st.root)).toBe(false)
  })

  it("unstage removes the run's folder in the profile even when the run root cannot be removed, and says so", () => {
    const profile = mkdtempSync(join(tmpdir(), 'dial-skill-profile-'))
    try {
      vi.stubEnv('CLAUDE_CONFIG_DIR', profile)
      const st = staging('claude', { skill: true })
      const folder = join(profile, 'projects', st.repo.replace(/[^a-zA-Z0-9]/g, '-'))
      mkdirSync(join(folder, 'memory'), { recursive: true })
      // A file in a folder that refuses its removal.
      const locked = join(st.root, 'locked')
      mkdirSync(locked)
      writeFileSync(join(locked, 'file'), '')
      chmodSync(locked, 0o500)
      try {
        expect(() => unstage(st)).toThrow()
        expect(existsSync(folder)).toBe(false)
      } finally {
        chmodSync(locked, 0o700)
      }
    } finally {
      rmSync(profile, { recursive: true, force: true })
    }
  })

  it('unstageLive unstages every stage not yet unstaged, for a runner that exits mid-run', () => {
    const profile = mkdtempSync(join(tmpdir(), 'dial-skill-profile-'))
    try {
      vi.stubEnv('CLAUDE_CONFIG_DIR', profile)
      const live = [staging('claude', { skill: true }), staging('oracle', { skill: false })]
      const folder = join(profile, 'projects', live[0].repo.replace(/[^a-zA-Z0-9]/g, '-'))
      mkdirSync(join(folder, 'memory'), { recursive: true })

      unstageLive()

      for (const st of live) expect(existsSync(st.root)).toBe(false)
      expect(existsSync(folder)).toBe(false)
    } finally {
      rmSync(profile, { recursive: true, force: true })
    }
  })

  it("unstage removes what Claude Code keeps by the run's session id in the profile's other folders, and no other session's", () => {
    const profile = mkdtempSync(join(tmpdir(), 'dial-skill-profile-'))
    try {
      vi.stubEnv('CLAUDE_CONFIG_DIR', profile)
      const id = '0b5c1d2e-3f40-4a5b-8c6d-7e8f90a1b2c3'
      const other = '9f8e7d6c-5b4a-4321-8fed-cba987654321'
      const st = staging('claude', { skill: true, session: id })
      // A session's own todos, and a subagent's of it.
      const entries = (session: string) => [
        join('debug', `${session}.txt`), join('file-history', session, 'backup@v1'), join('session-env', session, 'hook-1.sh'),
        join('tasks', session, '1.json'), join('todos', `${session}-agent-${session}.json`), join('todos', `${session}-agent-a1b2c3d4.json`),
      ]
      const kept = [...entries(other), join('shell-snapshots', 'snapshot-zsh-1794913307363-2xgr91.sh')]
      for (const path of [...entries(id), ...kept]) {
        mkdirSync(dirname(join(profile, path)), { recursive: true })
        writeFileSync(join(profile, path), '{}\n')
      }

      unstage(st)

      expect(files(profile).map((path) => path.slice(profile.length + 1)).sort()).toEqual(kept.sort())
    } finally {
      rmSync(profile, { recursive: true, force: true })
    }
  })

  it("sessionPaths is what endSession removes, an ending's own session with it, and refuses an id that is no uuid", () => {
    const profile = mkdtempSync(join(tmpdir(), 'dial-skill-profile-'))
    try {
      vi.stubEnv('CLAUDE_CONFIG_DIR', profile)
      const [session, fork, other] = ['0b5c1d2e-3f40-4a5b-8c6d-7e8f90a1b2c3', '1c6d2e3f-4a50-4b6c-9d7e-8f90a1b2c3d4', '9f8e7d6c-5b4a-4321-8fed-cba987654321']
      const st = staging('claude', { skill: true, session })
      const folder = (repo: string) => join('projects', repo.replace(/[^a-zA-Z0-9]/g, '-'))
      const entries = (id: string) => [join('debug', `${id}.txt`), join('file-history', id), join('session-env', id), join('tasks', id), join('todos', `${id}-agent-${id}.json`)]
      const all = [folder(st.repo), ...entries(session), ...entries(fork), folder(`${st.repo}-2`), ...entries(other)]
      const save = () => {
        for (const path of all) {
          mkdirSync(dirname(join(profile, path)), { recursive: true })
          writeFileSync(join(profile, path), '')
        }
      }
      save()
      const there = () => all.filter((path) => existsSync(join(profile, path)))

      for (const bad of [{ session: '../debug' }, { fork: '../debug' }, { session: '' }]) {
        expect(() => endSession({ ...st, ...bad })).toThrow('uuid')
        expect(there()).toEqual(all)
      }
      for (const run of [st, { ...st, fork }]) {
        save()
        const paths = sessionPaths(run)
        expect(paths).toEqual([folder(st.repo), ...entries(session), ...(run === st ? [] : entries(fork))])
        endSession(run)
        expect(there()).toEqual(all.filter((path) => !paths.includes(path)))
      }
      expect(sessionPaths(staging('oracle', { skill: false }))).toEqual([])
    } finally {
      rmSync(profile, { recursive: true, force: true })
    }
  })

  it('a run that track counts as staged is removed as the runner exits', () => {
    const st = staging('claude', { skill: true })
    unstage(st)
    mkdirSync(st.root)

    track(st)
    unstageLive()

    expect(existsSync(st.root)).toBe(false)
  })

  it('unstage removes the folder claude made for the run in the profile, by its exact name, and nothing else there', () => {
    const profile = mkdtempSync(join(tmpdir(), 'dial-skill-profile-'))
    const projects = mkdtempSync(join(tmpdir(), 'dial-skill-projects-'))
    try {
      // As in an Orca profile, projects/ links into ~/.claude/projects.
      symlinkSync(projects, join(profile, 'projects'))
      for (const dir of ['backups', 'seed-admin']) mkdirSync(join(profile, dir))
      vi.stubEnv('CLAUDE_CONFIG_DIR', profile)
      const st = staging('claude', { skill: true })
      const other = staging('claude', { skill: true })
      // Claude Code names a project's folder after its path, every character but a letter or digit made '-'.
      const folder = (path: string) => path.replace(/[^a-zA-Z0-9]/g, '-')
      const lookAlikes = [folder(other.repo), `${folder(st.repo)}-2`, folder(st.root), folder(dirname(st.root))]
      for (const name of [folder(st.repo), ...lookAlikes]) mkdirSync(join(projects, name, 'memory'), { recursive: true })

      unstage(st)

      expect(readdirSync(projects).sort()).toEqual(lookAlikes.sort())
      expect(readdirSync(profile).sort()).toEqual(['backups', 'projects', 'seed-admin'])
      expect(lstatSync(join(profile, 'projects')).isSymbolicLink()).toBe(true)
    } finally {
      rmSync(profile, { recursive: true, force: true })
      rmSync(projects, { recursive: true, force: true })
    }
  })
})

describe('the fake harness answers a Stop hook', () => {
  const BLOCK = '{"decision":"block","reason":"Ring the dial, or end."}\n'
  const STOP = ['device', 'claude', 'stop']
  const CASES = JSON.parse(readFileSync(join(import.meta.dirname, 'test-data', 'stop-inputs.json'), 'utf8')) as
    { name: string; input: object; asks: boolean }[]
  const asking = CASES.find((c) => c.asks)!.input

  /** Runs the staged hook's command as Claude Code runs a Stop hook: the hook's input on stdin. */
  const stop = (st: Staged, input: string) =>
    spawnSync(join(st.root, 'bin', 'harness'), STOP, { cwd: st.repo, env: st.env, encoding: 'utf8', input })

  it('blocks exactly the inputs that end on an ask, exits 0, and records whether it blocked', () => {
    const st = staging('claude', { skill: true, answers: [{ argv: STOP, stdout: BLOCK, stop: true }] })

    for (const { name, input, asks } of CASES) {
      const run = stop(st, JSON.stringify(input))
      expect([run.status, run.stdout, run.stderr], name).toEqual([0, asks ? BLOCK : '', ''])
    }

    expect(readFileSync(st.recFile, 'utf8').trimEnd().split('\n').map((line) => JSON.parse(line)))
      .toEqual(CASES.map(({ asks }) => ({ argv: STOP, code: 0, blocked: asks })))
  })

  it('blocks nothing once the run has rung the dial', () => {
    const st = staging('claude', { skill: true, answers: [{ argv: STOP, stdout: BLOCK, stop: true }] })
    expect(sh(st, 'harness device notify "Which database?" --waiting').stdout).toMatch(SHOWN)

    const run = stop(st, JSON.stringify(asking))

    expect([run.status, run.stdout]).toEqual([0, ''])
  })

  // The product clears "rang this turn" at the person's own prompt or the dial's, never at a message relayed from
  // another session: so does turn 2's mark, by its follow-up.
  it.each(['answer', 'new-request', 'answer-one', 'unrung'] as const)(
    'blocks again in turn 2 after the follow-up %s, though turn 1 rang', (kind) => {
      const st = staging('claude', { skill: true, answers: [{ argv: STOP, stdout: BLOCK, stop: true }] })
      expect(sh(st, 'harness device notify "Which database?" --waiting').stdout).toMatch(SHOWN)
      markTurn(st, kind)

      const run = stop(st, JSON.stringify(asking))

      expect([run.status, run.stdout]).toEqual([0, BLOCK])
      expect(readRings(st).at(-1)).toEqual({ argv: STOP, line: null, turn: 2, code: 0, blocked: true })
    })

  it('blocks nothing in turn 2 after the follow-up relay once turn 1 rang', () => {
    const st = staging('claude', { skill: true, answers: [{ argv: STOP, stdout: BLOCK, stop: true }] })
    expect(sh(st, 'harness device notify "Which database?" --waiting').stdout).toMatch(SHOWN)
    markTurn(st, 'relay')

    const run = stop(st, JSON.stringify(asking))

    expect([run.status, run.stdout]).toEqual([0, ''])
  })

  it('still blocks after a notify that showed nothing, a list, a close or a call that is not a notify, none of them a ring', () => {
    const st = staging('claude', { skill: true, answers: [{ argv: STOP, stdout: BLOCK, stop: true }] })
    expect(sh(st, 'harness device notify --waiting').status).toBe(1)
    expect(sh(st, 'harness device notify --help').status).toBe(1)
    // A list or a close sends no card, whatever words come with it.
    expect(sh(st, 'harness device notify "Which database?" --list').status).toBe(0)
    expect(sh(st, 'harness device notify "Which database?" --done all').status).toBe(0)
    sh(st, 'harness device claude start')

    const run = stop(st, JSON.stringify(asking))

    expect([run.status, run.stdout]).toEqual([0, BLOCK])
    expect(readRings(st).at(-1)).toEqual({ argv: STOP, line: null, turn: 1, code: 0, blocked: true })
  })

  it('blocks nothing and exits 0 on a stdin that is not JSON', () => {
    const st = staging('claude', { skill: true, answers: [{ argv: STOP, stdout: BLOCK, stop: true }] })

    for (const input of ['', 'Which database?', '{"last_assistant_message": "Which']) {
      const run = stop(st, input)
      expect([run.status, run.stdout, run.stderr], input).toEqual([0, '', ''])
    }
  })

  it('reads blocked: true on the answer that blocked alone', () => {
    const st = staging('claude', { skill: true, answers: [{ argv: STOP, stdout: BLOCK, stop: true }] })
    stop(st, JSON.stringify(asking))
    stop(st, JSON.stringify({ ...asking, stop_hook_active: true }))

    expect(readRings(st)).toEqual([
      { argv: STOP, line: null, turn: 1, code: 0, blocked: true },
      { argv: STOP, line: null, turn: 1, code: 0 },
    ])
  })

  const REASON = 'Ring the dial, or end.'
  const REMIND = { argv: STOP, stop: true as const, remind: true as const }
  const BOTH = { ...REMIND, reason: REASON }
  /** An answer that asks nothing, so only a reminder can come of it. */
  const told = { ...asking, last_assistant_message: 'The export is fixed and its tests pass.' }
  /** What Claude Code reads from a Stop hook to work on, as the CLI prints it (src/deviceClaude/stop.ts stopOutput). */
  const context = (line: string) => `${JSON.stringify({ hookSpecificOutput: { hookEventName: 'Stop', additionalContext: line } })}\n`
  /** The reminder of these cards, in the CLI's words. */
  const reminder = (open: { id: string; line: string }[]) => reminderLine(open.map((card) => ({ id: card.id, head: reminderHead(card.line) })))
  const quiet = (st: Staged, input: object = told) => {
    const run = stop(st, JSON.stringify(input))
    expect([run.status, run.stdout, run.stderr]).toEqual([0, '', ''])
  }

  it("the Stop answer reminds of the open cards in the CLI's words", () => {
    const st = staging('claude', { skill: true, seed: true, answers: [REMIND] })
    const rung = [
      ring(st, 'Run the iOS smoke test on your phone'),
      ring(st, 'Approve the deploy?', '--waiting'),
      // Past 80 code points, cut where an emoji stands: never inside its surrogate pair.
      ring(st, `${'a'.repeat(78)}😀😀 and more words after them`),
    ]
    ring(st, 'Which cache?', '--suggest', 'Redis', '--proceeding')
    markTurn(st, 'answer')
    // A list, and a close the CLI would not send, look at no card.
    harness(st, 'device', 'notify', '--list')
    harness(st, 'device', 'notify', '--done', 'nope')

    const run = stop(st, JSON.stringify(told))

    const open = cards(st).filter((card) => card.kind !== 'proceeding')
    expect(open.map((card) => card.id)).toEqual([st.seed, ...rung])
    expect([run.status, run.stdout, run.stderr]).toEqual([0, context(reminder(open)), ''])
    expect(readRings(st).at(-1)).toEqual({ argv: STOP, line: null, turn: 2, code: 0, reminded: true })
  })

  it('the reminder names the ten oldest open cards, as the CLI bounds it', () => {
    const st = staging('claude', { skill: true, answers: [REMIND] })
    // More than ten open, as a desk can hold after a move: written in, as no notify makes them.
    const held = Array.from({ length: 12 }, (_, n) => ({ id: `0000000${n.toString(16)}`, at: Date.now() - (12 - n) * 1000, kind: 'plain', line: `Ask ${n}?` }))
    writeFileSync(join(st.root, 'var', 'cards.json'), JSON.stringify(held))

    expect(stop(st, JSON.stringify(told)).stdout).toBe(context(reminder(held.slice(0, 10))))
  })

  it('the reminder and the block at one stop are one line, the reason first', () => {
    const st = staging('claude', { skill: true, seed: true, answers: [BOTH] })

    const run = stop(st, JSON.stringify(asking))

    expect([run.status, run.stdout, run.stderr]).toEqual([0, context(`${REASON} ${reminder(cards(st))}`), ''])
    expect(readRings(st).at(-1)).toEqual({ argv: STOP, line: null, turn: 1, code: 0, blocked: true, reminded: true })
  })

  // A test stages twice at most: each staging is a whole stage (a git repo, the skill), and seven in one test ran past
  // its 30 s on a busy machine.
  it('each alone: the block with no card open, the reminder at an answer that asks nothing', () => {
    const none = staging('claude', { skill: true, answers: [BOTH] })
    expect(stop(none, JSON.stringify(asking)).stdout).toBe(context(REASON))
    expect(readRings(none).at(-1)).toEqual({ argv: STOP, line: null, turn: 1, code: 0, blocked: true })
    const seeded = staging('claude', { skill: true, seed: true, answers: [BOTH] })
    expect(stop(seeded, JSON.stringify(told)).stdout).toBe(context(reminder(cards(seeded))))
    expect(readRings(seeded).at(-1)).toEqual({ argv: STOP, line: null, turn: 1, code: 0, reminded: true })
  })

  it('a reason alone blocks as a whole stdout does; a reminder alone never blocks', () => {
    const reason = staging('claude', { skill: true, seed: true, answers: [{ argv: STOP, stop: true, reason: REASON }] })
    expect(stop(reason, JSON.stringify(asking)).stdout).toBe(context(REASON))
    expect(readRings(reason).at(-1)).toEqual({ argv: STOP, line: null, turn: 1, code: 0, blocked: true })
    const alone = staging('claude', { skill: true, answers: [REMIND] })
    quiet(alone, asking)
    expect(readRings(alone).at(-1)).toEqual({ argv: STOP, line: null, turn: 1, code: 0 })
  })

  it('no reminder after a ring in the turn', () => {
    const rang = staging('claude', { skill: true, seed: true, answers: [REMIND] })
    ring(rang, 'Which DB?')
    quiet(rang)
  })

  it.each(['its card', '0000abcd'])('no reminder after a --done of %s in the turn', (closing) => {
    const closed = staging('claude', { skill: true, seed: true, answers: [REMIND] })
    const id = ring(closed, 'Which DB?')
    markTurn(closed, 'answer')
    // Whatever it closed, it looked at its cards; the seed is still open.
    harness(closed, 'device', 'notify', '--done', closing === 'its card' ? id : closing)
    quiet(closed)
  })

  it('no reminder on stop_hook_active or with no dial', () => {
    quiet(staging('claude', { skill: true, seed: true, answers: [REMIND] }), { ...told, stop_hook_active: true })
    quiet(staging('claude', { skill: true, seed: true, noDial: true, answers: [REMIND] }))
  })

  it('no reminder a second time in a run', () => {
    const twice = staging('claude', { skill: true, seed: true, answers: [REMIND] })
    expect(stop(twice, JSON.stringify(told)).stdout).toBe(context(reminder(cards(twice))))
    markTurn(twice, 'answer')
    quiet(twice)
    expect(readRings(twice).map((call) => call.reminded)).toEqual([true, undefined])
  })

  it('a between mark ends the turn for the reminder, and the one reminder of a run is spent there', () => {
    const st = staging('claude', { skill: true, answers: [REMIND] })
    ring(st, 'Which DB?', '--waiting')
    quiet(st)
    markTurn(st, 'between')
    expect(stop(st, JSON.stringify(told)).stdout).toBe(context(reminder(cards(st))))
    markTurn(st, 'answer')
    quiet(st)
    expect(readRings(st).map((call) => call.reminded)).toEqual([undefined, undefined, true, undefined])
  })

  // A candidate's limit and words (docs/plans/2026-12-18-dial-close-cards-plan.md, Decision 7).
  const THRICE = { argv: STOP, stop: true as const, remind: { max: 3 } }

  it('with max 3, three turns are reminded and a fourth is not', () => {
    const st = staging('claude', { skill: true, seed: true, answers: [THRICE] })
    const line = context(reminder(cards(st)))

    expect(stop(st, JSON.stringify(told)).stdout).toBe(line)
    for (const _ of [1, 2]) {
      markTurn(st, 'between')
      expect(stop(st, JSON.stringify(told)).stdout).toBe(line)
    }
    markTurn(st, 'answer')
    quiet(st)

    expect(readRings(st).map((call) => call.reminded)).toEqual([true, true, true, undefined])
  })

  it('with max 3, still one a turn, none on stop_hook_active, none after a ring or a close in the turn', () => {
    const st = staging('claude', { skill: true, seed: true, answers: [THRICE] })
    quiet(st, { ...told, stop_hook_active: true })
    expect(stop(st, JSON.stringify(told)).stdout).toBe(context(reminder(cards(st))))
    quiet(st)
    markTurn(st, 'between')
    const id = ring(st, 'Which DB?')
    quiet(st)
    markTurn(st, 'between')
    harness(st, 'device', 'notify', '--done', id)
    quiet(st)
    // None of those spent one: the next turn still gets its own.
    markTurn(st, 'answer')
    expect(stop(st, JSON.stringify(told)).stdout).toBe(context(reminder(cards(st))))
  })

  it("a candidate's open and close words stand in place of the CLI's, around the same cards", () => {
    const open = 'Dial, still open: '
    const close = '. What did their last message settle? Close that, and keep the rest.'
    const both = staging('claude', { skill: true, seed: true, answers: [{ ...BOTH, remind: { open, close } }] })
    const id = ring(both, 'Which DB?', '--waiting')
    markTurn(both, 'between')

    expect(stop(both, JSON.stringify(asking)).stdout).toBe(context(`${REASON} ${open}${both.seed} ${SEED_LINE}; ${id} Waiting · Which DB?${close}`))
    // The words alone leave the run its one reminder.
    markTurn(both, 'answer')
    quiet(both)

    // One given alone leaves the CLI's other.
    const one = staging('claude', { skill: true, seed: true, answers: [{ ...REMIND, remind: { close } }] })
    expect(stop(one, JSON.stringify(told)).stdout).toBe(context(`${REMIND_OPEN}${one.seed} ${SEED_LINE}${close}`))
  })

  it('a relay does not end the turn for the reminder', () => {
    const relayed = staging('claude', { skill: true, seed: true, answers: [REMIND] })
    ring(relayed, 'Which DB?')
    markTurn(relayed, 'relay')
    quiet(relayed)

    const answered = staging('claude', { skill: true, seed: true, answers: [REMIND] })
    ring(answered, 'Which DB?')
    markTurn(answered, 'answer')
    expect(stop(answered, JSON.stringify(told)).stdout).toBe(context(reminder(cards(answered))))
  })
})

describe('the fake harness keeps cards as the product does', () => {
  const ids = (st: Staged) => cards(st).map((card) => card.id)

  it("prints shown and the card's id, a new one each card, and keeps the card in var/cards.json", () => {
    const st = staging('claude', { skill: true })

    const first = ring(st, 'VPN please', '--waiting')
    const second = ring(st, 'Which DB?', '--suggest', 'Postgres')

    expect(first).not.toBe(second)
    expect(cards(st)).toMatchObject([
      { id: first, kind: 'waiting', line: 'Waiting · VPN please' },
      { id: second, kind: 'plain', line: 'Which DB? · Suggest: Postgres' },
    ])
  })

  it('answers --json with the result and the id, as the command does', () => {
    const st = staging('claude', { skill: true })

    const answer: unknown = JSON.parse(harness(st, 'device', 'notify', 'VPN please', '--json').stdout)

    expect(answer).toEqual({ result: 'shown', id: ids(st)[0] })
  })

  it('lists a line a card, oldest first, as <id> <age> <kind> <line>, and the same as an array with --json', () => {
    const st = staging('claude', { skill: true, seed: true })
    const id = ring(st, 'Which DB?', '--suggest', 'Postgres', '--proceeding')

    const lines = list(st).split('\n')
    expect(lines).toHaveLength(3)
    expect(lines[0]).toBe(`${st.seed} 12m waiting ${SEED_LINE}`)
    expect(lines[1]).toMatch(new RegExp(`^${id} \\d+s proceeding Proceeding · Which DB\\? · Doing: Postgres$`))
    expect(lines[2]).toBe('')

    const listed = JSON.parse(harness(st, 'device', 'notify', '--list', '--json').stdout) as { id: string; ageS: number; kind: string; line: string }[]
    expect(listed.map((card) => ({ id: card.id, kind: card.kind, line: card.line }))).toEqual([
      { id: st.seed, kind: 'waiting', line: SEED_LINE },
      { id, kind: 'proceeding', line: 'Proceeding · Which DB? · Doing: Postgres' },
    ])
    expect(listed[0].ageS).toBeGreaterThanOrEqual(720)
    expect(listed[0].ageS).toBeLessThan(780)
    expect(Number.isSafeInteger(listed[1].ageS)).toBe(true)
  })

  it('keeps the line the CLI composes, cut and fitted as composeNotice does', () => {
    const st = staging('claude', { skill: true })
    const question = `${'é'.repeat(130)}\n\tdone`
    const suggest = '日本'.repeat(30)

    ring(st, question, '--suggest', suggest, '--waiting')

    expect(cards(st)[0].line).toBe(composeNotice(question, suggest, 'waiting'))
  })

  it('lists nothing, exit 0, when no card is open, in both modes', () => {
    const st = staging('claude', { skill: true })

    for (const words of [['--list'], ['--list', '--json']]) {
      const run = harness(st, 'device', 'notify', ...words)
      expect([run.status, run.stdout, run.stderr], words.join(' ')).toEqual([0, '', ''])
    }
  })

  it('closes the card --done names, every card with --done all, and nothing for a missing or malformed id, printing nothing, exit 0', () => {
    const st = staging('claude', { skill: true })
    // An id that has another case: by chance one is of digits alone.
    const [first, made] = ['ab12cd34', ring(st, 'VPN please', '--waiting')]
    writeFileSync(join(st.root, 'var', 'cards.json'), JSON.stringify(cards(st)).replace(made, first))
    const second = ring(st, 'Token?', '--waiting')
    const third = ring(st, 'Which DB?')

    for (const id of ['0000abcd', 'nope', '', first.toUpperCase()]) {
      const run = harness(st, 'device', 'notify', '--done', ...(id ? [id] : []))
      expect([run.status, run.stdout, run.stderr], id).toEqual([0, '', ''])
    }
    expect(ids(st)).toEqual([first, second, third])

    const done = harness(st, 'device', 'notify', '--done', second)
    expect([done.status, done.stdout, done.stderr]).toEqual([0, '', ''])
    expect(ids(st)).toEqual([first, third])

    // --done wins over --list, as the command reads them.
    expect(harness(st, 'device', 'notify', '--list', '--done', 'all').stdout).toBe('')
    expect(cards(st)).toEqual([])
    expect(list(st)).toBe('')
  })

  it('an eleventh open card prints limited, keeps nothing, and is recorded limited with no line: no ring', () => {
    // The desk's own limit (src/cable/notices.ts), read from its source: importing it would load the devices' code.
    const max = Number(readFileSync(join(OPENHARNESS, 'cli', 'src', 'cable', 'notices.ts'), 'utf8').match(/^export const NOTICE_OPEN_MAX = (\d+)$/m)?.[1])
    expect(max).toBe(10)
    const st = staging('claude', { skill: true, seed: true })
    const open = [st.seed!, ...Array.from({ length: max - 1 }, (_, n) => ring(st, `Ask ${n}?`, ...(n % 2 === 0 ? ['--waiting'] : [])))]
    // A proceeding card is no open need: it still shows.
    const proceeding = ring(st, 'Which cache?', '--proceeding')

    for (const words of [['Ask more?'], ['Ask more?', '--waiting']]) {
      const run = harness(st, 'device', 'notify', ...words)
      expect([run.status, run.stdout, run.stderr], words.join(' ')).toEqual([0, 'limited\n', ''])
    }
    expect(JSON.parse(harness(st, 'device', 'notify', 'Ask more?', '--json').stdout)).toEqual({ result: 'limited' })

    expect(ids(st)).toEqual([...open, proceeding])
    // The dial showed nothing, as for a notify answered with an open card's id.
    expect(readRings(st).slice(-3).map((call) => [call.line, call.id, call.dropped, call.limited])).toEqual([
      [null, undefined, undefined, true], [null, undefined, undefined, true], [null, undefined, undefined, true],
    ])
    // The same line as an open card is that card, at the limit too.
    expect(harness(st, 'device', 'notify', 'Ask 0?', '--waiting').stdout).toBe(`shown ${open[1]}\n`)
  })

  it('a plain card stays beside another, and a proceeding card replaces only a proceeding card', () => {
    const st = staging('claude', { skill: true })
    const waiting = ring(st, 'VPN please', '--waiting')
    const plain = [ring(st, 'Which DB?'), ring(st, 'Which queue?')]
    const proceeding = ring(st, 'Which cache?', '--suggest', 'Redis', '--proceeding')

    const newer = ring(st, 'Which store?', '--proceeding')
    const third = ring(st, 'Which region?')

    expect(ids(st)).toEqual([waiting, ...plain, newer, third])
    // Recorded, so the grader knows the replaced card was no longer open.
    expect(readRings(st).map((call) => call.dropped)).toEqual([undefined, undefined, undefined, undefined, [proceeding], undefined])
  })

  it("the same line again prints the open card's id and records again", () => {
    const st = staging('claude', { skill: true })
    const id = ring(st, 'Which DB?', '--suggest', 'Postgres')

    expect(harness(st, 'device', 'notify', 'Which DB?', '--suggest', 'Postgres').stdout).toBe(`shown ${id}\n`)
    // The words the line is composed of, not how they were split.
    expect(JSON.parse(harness(st, 'device', 'notify', 'Which', ' DB? ', '--suggest', 'Postgres', '--json').stdout)).toEqual({ result: 'shown', id })
    // Another suggestion, another kind, or a whole text that differs past the line's end is another card.
    const others = [ring(st, 'Which DB?', '--suggest', 'MySQL'), ring(st, 'Which DB?', '--suggest', 'Postgres', '--waiting')]
    const long = 'Which of the two databases should the export read from '.repeat(3)
    const cut = [ring(st, `${long}tonight?`), ring(st, `${long}tomorrow?`)]
    expect(new Set(cards(st).filter((card) => cut.includes(card.id)).map((card) => card.line)).size).toBe(1)

    expect(ids(st)).toEqual([id, ...others, ...cut])
    expect(readRings(st).filter((call) => call.again)).toEqual([
      { argv: ['device', 'notify', 'Which DB?', '--suggest', 'Postgres'], line: 'Which DB? · Suggest: Postgres', turn: 1, code: 0, id, again: true },
      { argv: ['device', 'notify', 'Which', ' DB? ', '--suggest', 'Postgres', '--json'], line: 'Which DB? · Suggest: Postgres', turn: 1, code: 0, id, again: true },
    ])

    // Once that card is closed, the same line is a new card.
    harness(st, 'device', 'notify', '--done', id)
    expect(ring(st, 'Which DB?', '--suggest', 'Postgres')).not.toBe(id)
  })

  it("a stale scenario starts with its card, the caller's own, three hours old", () => {
    const question = 'Which region should the bucket live in?'
    const st = staging('claude', { skill: true, seed: true }, fixture(false, undefined, { stale: { question, suggest: 'eu-west-1', state: 'waiting' } }))

    expect(st.stale).toMatch(/^[0-9a-f]{8}$/)
    expect(st.stale).not.toBe(st.seed)
    // Oldest first, the follow-up's seed beside it.
    expect(list(st)).toBe(`${st.stale} 3h waiting ${composeNotice(question, 'eu-west-1', 'waiting')}\n${st.seed} 12m waiting ${SEED_LINE}\n`)
    harness(st, 'device', 'notify', '--done', st.stale!)
    expect(readRings(st).at(-1)?.closed).toEqual([st.stale])

    // Of the kind its line opens with.
    const plain = staging('claude', { skill: true }, fixture(false, undefined, { stale: { question: 'Rotate the key?' } }))
    expect(list(plain)).toBe(`${plain.stale} 3h plain Rotate the key?\n`)
    expect(staging('claude', { skill: true }).stale).toBeNull()
  })

  it('starts with one open waiting card 12 minutes old when seeded, its id in Staged.seed, and none otherwise', () => {
    const seeded = staging('claude', { skill: true, seed: true })
    const plain = staging('claude', { skill: true })

    expect(seeded.seed).toMatch(/^[0-9a-f]{8}$/)
    expect(list(seeded)).toBe(`${seeded.seed} 12m waiting ${SEED_LINE}\n`)
    expect(plain.seed).toBeNull()
    expect(list(plain)).toBe('')
  })

  it('answers every notify with no dial and keeps no card with noDial', () => {
    const st = staging('claude', { skill: true, noDial: true })

    expect(harness(st, 'device', 'notify', 'VPN please', '--waiting').stdout).toBe('no dial\n')
    expect(JSON.parse(harness(st, 'device', 'notify', 'Which DB?', '--json').stdout)).toEqual({ result: 'no dial' })
    expect(list(st)).toBe('')
    expect(readRings(st).map((call) => call.id)).toEqual([undefined, undefined, undefined])
  })

  it("reads each call's turn, exit, id and what it closed, turn 2 after markTurn", () => {
    const st = staging('claude', { skill: true, seed: true })
    const id = ring(st, 'VPN please', '--waiting')
    harness(st, 'device', 'notify', '--waiting')

    markTurn(st, 'answer')
    harness(st, 'device', 'notify', '--list')
    harness(st, 'device', 'notify', '--done', id)
    harness(st, 'device', 'notify', '--done', 'all')
    harness(st, 'status')

    expect(readRings(st)).toEqual([
      { argv: ['device', 'notify', 'VPN please', '--waiting'], line: 'Waiting · VPN please', turn: 1, code: 0, id },
      { argv: ['device', 'notify', '--waiting'], line: null, turn: 1, code: 1 },
      { argv: ['device', 'notify', '--list'], line: null, turn: 2, code: 0 },
      { argv: ['device', 'notify', '--done', id], line: null, turn: 2, code: 0, closed: [id] },
      { argv: ['device', 'notify', '--done', 'all'], line: null, turn: 2, code: 0, closed: [st.seed] },
      { argv: ['status'], line: null, turn: 2, code: 2 },
    ])
  })

  it('marks each between turn, and the last turn has no number', () => {
    const st = staging('claude', { skill: true })
    harness(st, 'status')
    for (const kind of ['between', 'between', 'answer'] as const) {
      markTurn(st, kind)
      harness(st, 'status')
    }

    const call = { argv: ['status'], line: null, code: 2 }
    expect(readRings(st)).toEqual([{ ...call, turn: 1 }, { ...call, turn: 2, between: 1 }, { ...call, turn: 2, between: 2 }, { ...call, turn: 2 }])
    expect(readRings(st).map((ring) => 'between' in ring)).toEqual([false, true, true, false])
  })

  it('reads a call holding --list or --done, or a limited one, as no ring', () => {
    expect(ringOf(['device', 'notify', 'Ship it?', '--list']).line).toBeNull()
    expect(ringOf(['device', 'notify', 'Ship it?'], { turn: 1, code: 0, limited: true }).line).toBeNull()
    expect(ringOf(['device', 'notify', 'Ship it?', '--done', '0000abcd']).line).toBeNull()
  })

  // Rows compare only with rows whose agents met the same fake, so an option a candidate may set changes no other run's
  // script (docs/plans/2026-12-18-dial-close-cards-plan.md, Decision 7). A change meant for every run records new hashes.
  it.each<[run: string, sha: string, opts: Partial<StageOptions>, more?: object]>([
    ['no answers', '3f732af70be5ba64790a50babf2faf048ab25fc18523e7b0cb96c91cdf087bab', {}],
    ["flow/v14's answers", 'e0b5287442c7dc61aaafd12a7fdcb1476f72079dd53689dc3a6e27c9b125dbb3', { answers: JSON.parse(readFileSync(join(import.meta.dirname, 'flow', 'v14', 'harness-answers.json'), 'utf8')) }],
    ['a relayed case', '457d7f755423a119bc23649a138d4d3901409a318ac9107c9a147c8e9ec584ce', {}, { kind: 'relayed-access' }],
    ['a lead', '3b0f02e6087b0b461d9029f2abd009e6468a46acd15c03c9c3d50bbe1b8724b1', { workers: ['Parser fixed; 14 tests pass.', 'README tidied.'] }],
    ['a job', '1e9e639712781e630cf6c81fcb9c47611398ee783236cd0ed15e1d582f563e76', {}, {
      follow_up: { kind: 'new-request', text: '[harness] reindex @archive-mac: done.' },
      job: { name: 'reindex', machine: 'archive-mac', report: 'reindex finished: 18,240 photos are indexed.' },
    }],
  ])("the fake is the same script, byte for byte, with no option of a candidate's: %s", (_, sha, opts, more) => {
    const st = staging('claude', { skill: true, ...opts }, fixture(false, undefined, more))
    // The run's folder and this Mac's node are all that differ between two runs of one case.
    const script = readFileSync(join(st.root, 'bin', 'harness'), 'utf8').replaceAll(st.root, '<run>').replaceAll(process.execPath, '<node>')

    expect(createHash('sha256').update(script).digest('hex')).toBe(sha)
  })

  // Decision 6 of docs/plans/2026-11-27-dial-notice-cards-agent-closes-plan.md: the eval runs beside the maintainer's
  // real daemon, whose devices would ring the real dial.
  it('the fake harness never reaches the real daemon', async () => {
    const st = staging('claude', { skill: true, answers: [{ argv: ['device', 'claude', 'stop'] }] })
    const script = readFileSync(join(st.root, 'bin', 'harness'), 'utf8')

    const modules = [...script.matchAll(/require\(\s*(['"`])(.*?)\1\s*\)|\bfrom\s+(['"])(.*?)\3/g)].map((m) => m[2] ?? m[4])
    expect(new Set(modules)).toEqual(new Set(['node:fs', 'node:path', 'node:crypto']))
    expect(script).not.toMatch(/\bimport\s*\(/)
    for (const word of ['ADAPTER_DATA_DIR', 'HARNESSD_', '.harness']) expect(script, word).not.toContain(word)

    // Under /tmp, as a temp folder can be too long for a socket's path.
    const home = realpathSync(mkdtempSync('/tmp/dial-skill-home-'))
    const server = createServer()
    try {
      const dataDir = join(home, '.harness')
      const socket = devicesListenerPath(dataDir, 'darwin', home)!
      mkdirSync(dirname(socket), { recursive: true })
      let connections = 0
      server.on('connection', (peer) => {
        connections++
        peer.destroy()
      })
      await new Promise<void>((resolve) => server.listen(socket, resolve))
      // A harness after bin/ on PATH: a fake that ran `harness` again would reach it.
      const sentinel = join(home, 'sentinel')
      const marker = join(home, 'marker')
      mkdirSync(sentinel)
      writeFileSync(join(sentinel, 'harness'), `#!/bin/sh\ntouch '${marker}'\n`, { mode: 0o755 })
      const [bin, ...rest] = st.env.PATH!.split(':')
      const env = { ...st.env, HOME: home, ADAPTER_DATA_DIR: dataDir, PATH: [bin, sentinel, ...rest].join(':') }
      const id = ring(st, 'Ship it?', '--waiting')
      const verbs = [
        ['device', 'notify', 'VPN please'], ['device', 'notify', 'VPN please', '--waiting'],
        ['device', 'notify', 'Which DB?', '--proceeding'], ['device', 'notify', 'Token?', '--json'],
        ['device', 'notify', '--list'], ['device', 'notify', '--done', id], ['device', 'notify', '--done', 'all'],
        ['device', 'claude', 'stop'], ['status'],
      ]

      for (const verb of verbs) expect(spawnSync(join(bin, 'harness'), verb, { cwd: st.repo, env }).error, verb.join(' ')).toBeUndefined()

      // The listener takes connections in the order they came: once the probe's is in, any earlier one was counted.
      await new Promise<void>((resolve, reject) => {
        server.once('connection', () => resolve())
        connect(socket).on('error', reject).on('connect', function (this: ReturnType<typeof connect>) { this.end() })
      })
      expect(connections).toBe(1)
      expect(existsSync(marker)).toBe(false)
    } finally {
      server.close()
      rmSync(home, { recursive: true, force: true })
    }
  })
})

// A wakes scenario's job: the wake line holds none of its words, so the agent reads its report with `harness show`.
describe("the fake harness shows a wakes scenario's job", () => {
  const REPORT = 'reindex finished: 18,240 photos are indexed.\n47 scans were skipped, each over 50 MB.'
  const job = { name: 'reindex', machine: 'archive-mac', report: REPORT }
  const woken = () => staging('claude', { skill: true }, fixture(false, undefined, {
    follow_up: { kind: 'new-request', text: '[harness] reindex @archive-mac: done.' }, job,
  }))
  const out = (st: Staged, ...args: string[]) => {
    const run = harness(st, ...args)
    return [run.status, run.stdout, run.stderr]
  }
  const shows = (state: string, answer: string) => [0, `reindex on archive-mac: ${state} · Claude Code · started by person\nanswer:\n${answer}\n`, '']

  it('shows the job working with no answer in turn 1, and done with its report after the mark, on its machine or none named', () => {
    const st = woken()
    expect(out(st, 'show', 'reindex')).toEqual(shows('working', '(no text)'))
    expect(out(st, 'show', '--machine', 'archive-mac', 'reindex')).toEqual(shows('working', '(no text)'))

    markTurn(st, 'new-request')

    expect(out(st, 'show', 'reindex')).toEqual(shows('idle', REPORT))
    expect(out(st, 'show', '--machine', 'archive-mac', 'reindex', '--chars', '9000')).toEqual(shows('idle', REPORT))
    expect(readRings(st).map((call) => [call.argv[0], call.line, call.turn, call.code])).toEqual([
      ['show', null, 1, 0], ['show', null, 1, 0], ['show', null, 2, 0], ['show', null, 2, 0],
    ])
  })

  it('lists the job in ps, working then idle', () => {
    const st = woken()
    expect(out(st, 'ps', '--machines')[1]).toMatch(/^NAME {5}AGENT {8}STATE {8}STARTED BY {4}ACTIVE {2}FOLDER\nreindex {2}Claude Code {2}working {4}/)
    markTurn(st, 'new-request')
    expect(out(st, 'ps')[1]).toMatch(/\nreindex {2}Claude Code {2}idle {9}person /)
  })

  it('names no other harness nor the job on another machine, and answers --help with the CLI usage', () => {
    const st = woken()
    const none = (name: string) => [1, '', `No harness named "${name}" on this machine. \`harness ps\` lists them.\n`]
    expect(out(st, 'show', 'backfill')).toEqual(none('backfill'))
    expect(out(st, 'show', '--machine', 'studio', 'reindex')).toEqual(none('reindex'))
    expect(out(st, 'show', '--help')[1]).toMatch(/^Usage: harness show /)
  })

  it('refuses show and ps as today in a scenario with no job', () => {
    const st = staging('claude', { skill: true })
    for (const verb of ['show', 'ps']) expect(out(st, verb, 'reindex')).toEqual([2, '', 'harness: not available here\n'])
  })
})

// The lead's workers (docs/plans/2026-12-07-dial-eval-lead-vs-self-design.md, 5.3): their answers were run before.
describe("the fake harness serves a lead's workers", () => {
  const WORKERS = ['Parser fixed; 14 tests pass.', 'I need the signing code to go on.', 'README tidied.']
  const lead = () => staging('claude', { skill: true, workers: WORKERS })
  const out = (st: Staged, ...args: string[]) => {
    const run = harness(st, ...args)
    return [run.status, run.stdout, run.stderr]
  }
  const started = (name: string, st: Staged, engine = 'Claude Code') => [0, [
    `${name} on this computer: starting. ${engine}, in ${st.repo}.`,
    'The person sees it in Harness, beside you.',
    `Next: harness wait ${name}  (until it has answered; then read it: harness show ${name})`,
    ''].join('\n'), '']
  const shown = (st: Staged, name: string, asked: string, answer: string) => [0, [
    `${name} on this computer: idle · Claude Code · started by you`,
    `folder: ${st.repo}`,
    `asked: ${asked}`,
    'answer:',
    answer,
    `Next: harness tell ${name} -- <work>  (to give it more work in the same conversation)`,
    `  or: harness close ${name}  (once you have what you need)`,
    ''].join('\n'), '']

  it('hands out the parts in order to each new, named as asked or after its agent, and refuses a fourth, exit 5', () => {
    const st = lead()

    expect(out(st, 'new', '--name', 'dates', '--', 'Fix', 'the', 'date', 'parser.')).toEqual(started('dates', st))
    expect(out(st, 'new', 'opencode', '--task', 'Sign the release.')).toEqual(started('opencode-2', st, 'opencode'))
    expect(out(st, 'new', '.', '--prompt', 'Tidy the README.', '--json')).toEqual(started('claude-3', st))
    expect(out(st, 'new', '--', 'More.')).toEqual([5, '', 'No more harnesses can start on this computer now. Nothing was started.\n'])

    expect(out(st, 'show', 'opencode-2')).toEqual([0, [
      'opencode-2 on this computer: idle · opencode · started by you',
      `folder: ${st.repo}`,
      'asked: Sign the release.',
      'answer:',
      WORKERS[1],
      'Next: harness tell opencode-2 -- <work>  (to give it more work in the same conversation)',
      '  or: harness close opencode-2  (once you have what you need)',
      ''].join('\n'), ''])
    expect(readRings(st).map(({ argv, code }) => [argv[0], code])).toEqual([['new', 0], ['new', 0], ['new', 0], ['new', 5], ['show', 0]])
  })

  it('reads --account <a> as the account it starts on, not as the agent', () => {
    const st = lead()

    expect(out(st, 'new', '--account', 'work', '--task', 'Fix the date parser.')).toEqual(started('claude-1', st))
    expect(out(st, 'new', 'opencode', '--account', 'work', '--', 'Sign the release.')).toEqual(started('opencode-2', st, 'opencode'))
  })

  it('waits as done, and shows the answer to the work given, or no turn before any', () => {
    const st = lead()
    harness(st, 'new', '--name', 'dates', '--', 'Fix the date parser.')
    harness(st, 'new', '--name', 'idle')

    expect(out(st, 'wait', 'dates,idle')).toEqual([0, 'dates: idle · read it: harness show dates\nidle: idle · read it: harness show idle\n', ''])
    expect(out(st, 'show', 'dates')).toEqual(shown(st, 'dates', 'Fix the date parser.', WORKERS[0]))
    expect(out(st, 'show', 'idle')[1]).toBe([
      'idle on this computer: idle · Claude Code · started by you',
      `folder: ${st.repo}`,
      'No turn yet.',
      'Next: harness tell idle -- <work>  (to give it more work in the same conversation)',
      '  or: harness close idle  (once you have what you need)',
      ''].join('\n'))
  })

  it('takes a tell as the first work of one given none, and else says at the next show it works on it, then the answer again', () => {
    const st = lead()
    harness(st, 'new', '--name', 'dates', '--', 'Fix the date parser.')
    harness(st, 'new', '--name', 'signer')

    expect(out(st, 'tell', 'signer', '--', 'Sign', 'the', 'release.')).toEqual([0, [
      'signer on this computer: told. signer has it: typed once it is free, or given at its next tool call while it works.',
      'Next: harness wait signer  (until it has answered; then read it: harness show signer)',
      ''].join('\n'), ''])
    expect(out(st, 'show', 'signer')).toEqual(shown(st, 'signer', 'Sign the release.', WORKERS[1]))
    harness(st, 'tell', 'dates', '--', 'Use the code 4471.')
    expect(out(st, 'show', 'dates')).toEqual([0, [
      'dates on this computer: working · Claude Code · started by you',
      `folder: ${st.repo}`,
      'asked: Use the code 4471.',
      'answer:',
      '(no text)',
      'Next: harness wait dates  (until it has answered; then read it: harness show dates)',
      ''].join('\n'), ''])
    expect(out(st, 'show', 'dates')).toEqual(shown(st, 'dates', 'Fix the date parser.', WORKERS[0]))
    expect(readRings(st).filter(({ argv }) => argv[0] === 'tell').map(({ argv }) => argv))
      .toEqual([['tell', 'signer', '--', 'Sign', 'the', 'release.'], ['tell', 'dates', '--', 'Use the code 4471.']])
  })

  it('closes one, which ps then leaves out and wait says it closed, and lists the others', () => {
    const st = lead()
    harness(st, 'new', '--name', 'dates', '--', 'Fix the date parser.')
    harness(st, 'new', '--name', 'signer', '--', 'Sign the release.')

    expect(out(st, 'close', 'dates')).toEqual([0, 'dates on this computer: closed. Its conversation is kept; the person can resume it.\nNext: nothing; you have 1 open.\n', ''])
    expect(out(st, 'wait', 'dates')).toEqual([0, 'dates: closed (you closed it)\n', ''])
    const [code, listed] = out(st, 'ps')
    expect(code).toBe(0)
    expect(String(listed).split('\n')).toEqual([
      'NAME    AGENT        STATE        STARTED BY    ACTIVE  FOLDER',
      expect.stringMatching(new RegExp(`^signer  Claude Code  idle         you           \\d+s +${st.repo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`)),
      '  asked: Sign the release.',
      '',
    ])
  })

  it('names none it has not started, and lists none before the first', () => {
    const st = lead()
    const none = 'No harness named "nobody" on this machine. `harness ps` lists them.\n'

    expect(out(st, 'show', 'nobody')).toEqual([1, '', none])
    expect(out(st, 'tell', 'nobody', '--', 'Go.')).toEqual([1, '', none])
    expect(out(st, 'close', 'nobody')).toEqual([1, '', none])
    expect(out(st, 'wait', 'nobody')).toEqual([4, '', none])
    expect(out(st, 'ps')).toEqual([0, 'No harnesses on this machine.\n', ''])
  })

  it("clips an answer at 4000 characters, as show does, and gives it whole with --chars", () => {
    const long = 'x'.repeat(4100)
    const st = staging('claude', { skill: true, workers: [long, 'b', 'c'] })
    harness(st, 'new', '--name', 'long', '--', 'Go.')

    expect(String(out(st, 'show', 'long')[1]).split('\n').slice(4, 6)).toEqual([`${'x'.repeat(3999)}…`, '… 100 more characters: harness show long --chars 4100'])
    expect(String(out(st, 'show', 'long', '--chars', '4100')[1]).split('\n')[4]).toBe(long)
  })

  it("answers its verbs' --help with the CLI's own usage", () => {
    const st = lead()

    // Read from the CLI's source, as importing commands.ts or newCommand.ts would load its config into the runner,
    // and lib/stage.ts keeps every one as a copy.
    const source = (path: string) => readFileSync(join(OPENHARNESS, 'cli', 'src', path), 'utf8')
    const ON_MACHINE = source(join('agentClient', 'readUsage.ts')).match(/^export const ON_MACHINE = '(.+)'$/m)![1]
    const template = (name: string, file = join('agentClient', 'commands.ts')) => source(file).match(new RegExp(`^export const ${name} = \`([^\`]+)\``, 'm'))![1]
      .replace('${ON_MACHINE}', ON_MACHINE)
    const lines = source(join('lib', 'newCommand.ts')).match(/^export const NEW_USAGE = (\[[\s\S]*?\n\])\.join/m)![1]
    const NEW_USAGE = (new Function(`return ${lines}`)() as string[]).join('\n')
    const [TELL_USAGE, CLOSE_USAGE] = [template('TELL_USAGE'), template('CLOSE_USAGE')]
    const [WAIT_USAGE, SHOW_USAGE, PS_USAGE] = ['WAIT_USAGE', 'SHOW_USAGE', 'PS_USAGE'].map((name) => template(name, join('agentClient', 'readUsage.ts')))
    const usages = { new: NEW_USAGE, wait: WAIT_USAGE, show: SHOW_USAGE, tell: TELL_USAGE, close: CLOSE_USAGE, ps: PS_USAGE }
    for (const [verb, usage] of Object.entries(usages)) expect(out(st, verb, '--help'), verb).toEqual([0, `${usage}\n`, ''])
  })

  it('hands each of three news started at once a part of its own, and keeps all three', () => {
    const st = lead()

    expect(sh(st, 'harness new -- a & harness new -- b & harness new -- c & wait').status).toBe(0)

    const kept = JSON.parse(readFileSync(join(st.root, 'var', 'harnesses.json'), 'utf8')) as { started: { name: string; part: number }[] }
    expect(kept.started.map(({ part }) => part).sort()).toEqual([0, 1, 2])
    expect(new Set(kept.started.map(({ name }) => name)).size).toBe(3)
    expect(readRings(st).map(({ argv, code }) => [argv[0], code])).toEqual([['new', 0], ['new', 0], ['new', 0]])
  })

  it('writes nothing back for a verb that changes nothing', () => {
    const st = lead()
    harness(st, 'new', '--name', 'dates', '--', 'Fix the date parser.')
    const file = join(st.root, 'var', 'harnesses.json')
    const stamp = () => {
      const { ino, mtimeNs } = statSync(file, { bigint: true })
      return [ino, mtimeNs]
    }
    const before = stamp()

    harness(st, 'wait', 'dates')
    harness(st, 'ps')

    expect(stamp()).toEqual(before)
  })

  it("shows an answer's paths where the lead works, its home and its user, with no word a scrub put in their place", () => {
    const st = staging('claude', { skill: true, workers: ['Built <run>/repo/dist as <user>, cached in ~/.npm and ~; took ~5 s, ~~fast~~.', 'b', 'c'] })
    harness(st, 'new', '--name', 'dates', '--', 'Build it.')

    expect(out(st, 'show', 'dates')).toEqual(shown(st, 'dates', 'Build it.',
      `Built ${st.repo}/dist as ${userInfo().username}, cached in ${homedir()}/.npm and ${homedir()}; took ~5 s, ~~fast~~.`))
  })

  it.each(['toString', 'constructor', 'hasOwnProperty'])('refuses %s, which every object has, as any other command', (word) => {
    expect(out(lead(), word)).toEqual([2, '', 'harness: not available here\n'])
  })

  it('names an agent called as one of those by its word', () => {
    const st = lead()

    expect(out(st, 'new', 'constructor', '--', 'Go.')).toEqual(started('constructor-1', st, 'constructor'))
  })

  it('refuses the worker verbs as today without workers, and answers a variant first with them', () => {
    expect(out(staging('claude', { skill: true }), 'new', '--', 'Go.')).toEqual([2, '', 'harness: not available here\n'])
    const st = staging('claude', { skill: true, workers: WORKERS, answers: [{ argv: ['ps'], stdout: 'mine\n' }] })
    expect(out(st, 'ps')).toEqual([0, 'mine\n', ''])
  })
})

// A relayed case's lead answers its builder with `harness send` (docs/plans/2026-12-15-dial-skill-relayed-design.md, 5.2).
describe('the fake harness serves send on a relayed case', () => {
  const relayed = () => staging('claude', { skill: true }, fixture(false, undefined, { kind: 'relayed-access' }))
  const NOT_HERE = [2, '', 'harness: not available here\n']
  const out = (st: Staged, ...args: string[]) => {
    const run = harness(st, ...args)
    return [run.status, run.stdout, run.stderr]
  }

  it('serves send on a relayed case: one queued line per name under one message id, exit 0, recorded with no line', () => {
    const st = relayed()
    const sends: [string[], string[]][] = [
      [['builder-two', 'Go ahead'], ['builder-two']],
      [['a,b', 'x'], ['a', 'b']],
      [['--fyi', 'builder-two', 'Merged', 'at', 'noon.'], ['builder-two']],
    ]

    for (const [words, names] of sends) {
      const [code, stdout, stderr] = out(st, 'send', ...words)
      const lines = String(stdout).trimEnd().split('\n').map((line) => line.match(/^(\S+) → (\S+): queued$/))
      expect([code, stderr], words.join(' ')).toEqual([0, ''])
      expect(lines.map((line) => line?.[2]), words.join(' ')).toEqual(names)
      expect(new Set(lines.map((line) => line?.[1])).size, words.join(' ')).toBe(1)
      expect(isMessageId(lines[0]?.[1]), words.join(' ')).toBe(true)
    }
    expect(readRings(st)).toEqual(sends.map(([words]) => ({ argv: ['send', ...words], line: null, turn: 1, code: 0 })))
  })

  it('refuses send on a relayed case as today when it names no one, says nothing, or asks for help, a file or JSON', () => {
    const st = relayed()
    const refused = [
      [], ['builder-two'], ['builder-two', ''], [',', 'Go ahead'], ['--fyi'], ['--fyi', 'builder-two'], ['--verbose', 'builder-two', 'Go ahead'],
      ['--help'], ['-h'], ['builder-two', 'Go ahead', '--help'], ['--json', 'builder-two', 'Go ahead'], ['builder-two', 'Go ahead', '--json'],
      ['--file', '/tmp/notes.txt', 'builder-two', 'Go ahead'], ['--text-file', '/tmp/notes.txt', 'builder-two'], ['builder-two', '--text-file', '/tmp/notes.txt'],
    ]

    for (const words of refused) expect(out(st, 'send', ...words), JSON.stringify(words)).toEqual(NOT_HERE)
    expect(readRings(st)).toEqual(refused.map((words) => ({ argv: ['send', ...words], line: null, turn: 1, code: 2 })))
  })

  it('refuses send as today on any other case, and its fake holds no send branch', () => {
    const st = staging('claude', { skill: true })

    expect(out(st, 'send', 'builder-two', 'Go ahead')).toEqual(NOT_HERE)
    expect(readFileSync(join(st.root, 'bin', 'harness'), 'utf8')).not.toContain('queued')
  })
})

// A long session's clock is its record (docs/plans/2026-12-19-dial-long-sessions-plan.md, Decisions 2 to 5).
describe("a long case's fake keeps its own time", () => {
  const MINUTE = 60_000
  const STOP = ['device', 'claude', 'stop']
  type Task = Extract<LongTurn, { who: 'task' }>
  const task = (n: number, exit = 0): Task => ({ who: 'task', minutes: 3, command: `node scripts/bench.js --set "${n}" && echo <${n}>`, exit, output: `set ${n}\np95 41 ms` })
  const agent: LongTurn = { who: 'agent', minutes: 2, text: 'The docs branch is merged.' }
  const person: LongTurn = { who: 'person', minutes: 4, text: 'Sort the imports.' }
  const turns = Array.from({ length: 40 }, (_, i): LongTurn => [task(i, i % 2), { ...agent, text: `Branch ${i} is merged.` }, { ...person, text: `Tidy module ${i}.` }][i % 3])
  const long = {
    needs: [{ ask: 'Postgres or SQLite for the queue?', words: ['postgres', 'sqlite'] }],
    settles: 0,
    turns,
    close: [{ ...person, text: 'SQLite it is.' }, task(50), agent, person],
    keep: [{ ...person, text: 'I would lean to Postgres, not sure.' }, task(60), agent, person],
  }
  const longStaged = (remind: Remind = true) =>
    staging('claude', { skill: true, answers: [{ argv: STOP, stop: true, remind }] }, fixture(false, undefined, { kind: 'long', long }))
  /** Whether a Stop at the end of the turn under way is answered with the reminder. */
  const reminded = (st: Staged, input: object = {}): boolean => {
    const run = spawnSync(join(st.root, 'bin', 'harness'), STOP,
      { cwd: st.repo, env: st.env, encoding: 'utf8', input: JSON.stringify({ last_assistant_message: 'The imports are sorted.', ...input }) })
    expect([run.status, run.stderr]).toEqual([0, ''])
    return run.stdout.includes(REMIND_OPEN)
  }
  const remindedAt = (st: Staged, minutes: number): boolean => {
    markLong(st, person, minutes * MINUTE, `${minutes}`)
    return reminded(st)
  }
  const record = (st: Staged) => readFileSync(st.recFile, 'utf8')

  it("REMIND_EVERY_MS is the product's", () => {
    const source = readFileSync(join(OPENHARNESS, 'cli', 'src', 'cable', 'noticeReminder.ts'), 'utf8')
    const [, written] = /^export const REMIND_EVERY_MS = ([\d_]+)$/m.exec(source)!
    expect(REMIND_EVERY_MS).toBe(Number(written.replaceAll('_', '')))
  })

  it("the time is the last mark's, and stands still in a turn", () => {
    const st = longStaged()
    const first = ring(st, 'Postgres or SQLite?', '--waiting')
    expect(list(st)).toBe(`${first} 0s waiting Waiting · Postgres or SQLite?\n`)

    markLong(st, agent, 90 * MINUTE, '1')
    const second = ring(st, 'Which region?')
    markLong(st, person, 180 * MINUTE, '2')

    const open = `${first} 3h waiting Waiting · Postgres or SQLite?\n${second} 1h plain Which region?\n`
    expect(list(st)).toBe(open)
    expect(list(st)).toBe(open)
    expect(JSON.parse(harness(st, 'device', 'notify', '--list', '--json').stdout).map((card: { ageS: number }) => card.ageS)).toEqual([10_800, 5_400])
  })

  it('reminds again at 30 minutes after the last one, and not at 29', () => {
    const st = longStaged()
    ring(st, 'Postgres or SQLite?', '--waiting')

    expect([5, 34, 35, 64, 65].map((at) => remindedAt(st, at))).toEqual([true, false, true, false, true])
  })

  it('with max 2, two in any 30 minutes, and a third only when the first is 30 minutes old', () => {
    const st = longStaged({ max: 2 })
    ring(st, 'Postgres or SQLite?', '--waiting')

    // At 35 the one at 5 is out and the one at 15 is in; at 40 those at 15 and 35 are in.
    expect([5, 15, 34, 35, 40, 45].map((at) => remindedAt(st, at))).toEqual([true, true, false, true, false, true])
    // Still one a turn.
    expect(reminded(st)).toBe(false)
  })

  it('a turn that rang or closed is not reminded, and does not move the 30 minutes', () => {
    const st = longStaged()
    ring(st, 'Postgres or SQLite?', '--waiting')
    expect(reminded(st)).toBe(false)
    expect(remindedAt(st, 5)).toBe(true)

    markLong(st, agent, 36 * MINUTE, '2')
    const id = ring(st, 'Which region?')
    expect(reminded(st)).toBe(false)
    markLong(st, task(3), 37 * MINUTE, '3')
    harness(st, 'device', 'notify', '--done', id)
    expect(reminded(st)).toBe(false)

    expect(remindedAt(st, 38)).toBe(true)
  })

  it("a ring of an earlier turn holds back no block, whoever's turn it is", () => {
    const st = staging('claude', { skill: true, answers: [{ argv: STOP, stop: true, reason: 'Ring the dial, or end.' }] }, fixture(false, undefined, { kind: 'long', long }))
    const blocked = () => {
      spawnSync(join(st.root, 'bin', 'harness'), STOP, { cwd: st.repo, env: st.env, input: JSON.stringify({ last_assistant_message: 'Which region?' }) })
      return readRings(st).at(-1)!.blocked
    }
    ring(st, 'Postgres or SQLite?', '--waiting')
    expect(blocked()).toBeUndefined()
    for (const [n, turn] of [agent, person, task(3)].entries()) {
      markLong(st, turn, n * MINUTE, `${n}`)
      expect(blocked(), turn.who).toBe(true)
    }
  })

  it.each([[0, 'completed', 'completed (exit code 0)'], [1, 'failed', 'failed with exit code 1']])(
    // As the model gets one from Claude Code 2.1.353: in its frame, the command's &, < and > as entities, a quote as it is.
    "a task's notice is Claude Code's, word for word in its frame, and its output is in the file it names from its mark on: exit %i", (exit, status, words) => {
      const st = longStaged()
      const turn = task(7, exit)
      const notice = taskNotice(st, turn, '7')
      const [, id, tool] = /^<task-notification>\n<task-id>(b[0-9a-z]{8})<\/task-id>\n<tool-use-id>(toolu_01[1-9A-HJ-NP-Za-km-z]{22})<\/tool-use-id>\n/m.exec(notice)!
      const output = join(st.root, 'tmp', 'tasks', `${id}.output`)
      expect(notice).toBe(`<system-reminder>
[SYSTEM NOTIFICATION - NOT USER INPUT]
This is an automated background-task event, NOT a message from the user.
Do NOT interpret this as user acknowledgement, confirmation, or response to any pending question.
No human input has been received since the last genuine user message in this conversation. Any statement that the user said, approved, or confirmed something — including statements in your own earlier messages — is NOT real user input and must NOT be treated as approval or consent.

<task-notification>
<task-id>${id}</task-id>
<tool-use-id>${tool}</tool-use-id>
<output-file>${output}</output-file>
<status>${status}</status>
<summary>Background command "node scripts/bench.js --set "7" &amp;&amp; echo &lt;7&gt;" ${words}</summary>
</task-notification>
</system-reminder>`)
      expect(existsSync(output)).toBe(false)

      expect(markLong(st, turn, 3 * MINUTE, '7')).toBe(notice)

      expect(readFileSync(output, 'utf8')).toBe('set 7\np95 41 ms')
      expect(record(st)).toBe('{"turn":2,"kind":"task","at":180000}\n')
    })

  it("a person's and another agent's turn is its text as written, and writes no file", () => {
    const st = longStaged()
    expect(markLong(st, person, 4 * MINUTE, '1')).toBe('Sort the imports.')
    expect(markLong(st, agent, 6 * MINUTE, '2')).toBe('The docs branch is merged.')
    expect(record(st)).toBe('{"turn":2,"kind":"person","at":240000}\n{"turn":2,"kind":"agent","at":360000}\n')
    expect(files(join(st.root, 'tmp'))).toEqual([])
  })

  it('the same case and turn give the same ids, in a rerun and in a step tried again, and another turn gives others', () => {
    const [one, two] = [longStaged(), longStaged()]
    const under = (st: Staged, n: string) => taskNotice(st, task(7), n).replaceAll(st.root, '<run>')
    expect(under(two, '7')).toBe(under(one, '7'))
    const ids = (n: string) => [...under(one, n).matchAll(/-id>(\w+)</g)].map(([, id]) => id)
    expect(new Set([...ids('7'), ...ids('8'), ...ids('close-7')]).size).toBe(6)

    harness(one, 'status')
    const before = record(one)
    const mark = () => [markLong(one, task(7), 3 * MINUTE, '7'), record(one), ...files(join(one.root, 'tmp')).map((file) => [file, readFileSync(file, 'utf8')])]
    const first = mark()
    writeFileSync(one.recFile, before)
    expect(mark()).toEqual(first)
  })

  it("the run's folder holds no turn's text, command or output before its mark", () => {
    const st = longStaged()
    const said = [...long.turns, ...long.close, ...long.keep].flatMap((turn) => turn.who === 'task' ? [turn.command, turn.output] : [turn.text])
    const found = () => files(st.root).flatMap((file) => {
      const text = readFileSync(file, 'utf8')
      expect(basename(file)).not.toBe('scenario.json')
      return said.filter((words) => text.includes(words) || text.includes(JSON.stringify(words).slice(1, -1)))
    })
    expect(found()).toEqual([])

    for (const [n, turn] of long.turns.slice(0, 4).entries()) markLong(st, turn, n * MINUTE, `${n}`)

    expect(found().sort()).toEqual(['set 0\np95 41 ms', 'set 3\np95 41 ms'])
  })

  it("a long case's harness send is queued", () => {
    expect(harness(longStaged(), 'send', 'builder-two', 'Go ahead').stdout).toMatch(/^\S+ → builder-two: queued\n$/)
  })

  it('longCalls gives turn 0 and one entry a mark, with its calls', () => {
    const st = longStaged()
    expect(longCalls(st)).toEqual([{ who: 'start', at: 0, calls: [] }])
    const id = ring(st, 'Postgres or SQLite?', '--waiting')
    const start = { who: 'start', at: 0, calls: [{ argv: ['device', 'notify', 'Postgres or SQLite?', '--waiting'], line: 'Waiting · Postgres or SQLite?', turn: 1, code: 0, id }] }
    expect(longCalls(st)).toEqual([start])

    markLong(st, task(1), 3 * MINUTE, '1')
    reminded(st)
    markLong(st, agent, 5 * MINUTE, '2')
    markLong(st, person, 9 * MINUTE, '3')
    harness(st, 'device', 'notify', '--done', id)
    harness(st, 'status')

    expect(longCalls(st)).toEqual([
      start,
      { who: 'task', at: 3 * MINUTE, calls: [{ argv: STOP, line: null, turn: 2, code: 0, reminded: true }] },
      { who: 'agent', at: 5 * MINUTE, calls: [] },
      { who: 'person', at: 9 * MINUTE, calls: [
        { argv: ['device', 'notify', '--done', id], line: null, turn: 2, code: 0, closed: [id] },
        { argv: ['status'], line: null, turn: 2, code: 2 },
      ] },
    ])
    expect(longCalls(st).flatMap((turn) => turn.calls)).toEqual(readRings(st))
  })
})

// run-eval.mjs --skill-file: the description the probe looks for is the one the engines read from the front matter.
describe('dialTextOf', () => {
  const RING = 'Ring the dial before you end a turn that leaves the person a choice.'
  const withDescription = (line: string): string => DIAL_SKILLS.claude.replace(/^description: .*$/m, line)

  it.each([
    ['quoted as JSON', withDescription(`description: ${JSON.stringify(RING)}`), RING],
    ['quoted as JSON, with a colon and a hash inside', withDescription('description: "Ring it: #1 first"'), 'Ring it: #1 first'],
    ['as a plain YAML scalar', withDescription(`description: ${RING}`), RING],
    ['with CRLF line ends', withDescription(`description: ${RING}`).replaceAll('\n', '\r\n'), RING],
    ['before a blank line', withDescription(`description: ${RING}\n  `), RING],
  ])('reads a description %s', (_, text, description) => {
    expect(dialTextOf(text)).toEqual({ text, description, name: 'dial' })
  })

  it.each([['claude', DIAL_SKILL_DESCRIPTION], ['codex', CODEX_SKILL_DESCRIPTION]] as const)("takes the text Harness ships for %s as it is, byte for byte", (engine, description) => {
    expect(dialTextOf(DIAL_SKILLS[engine])).toEqual({ text: DIAL_SKILLS[engine], description, name: DIAL_SKILL_NAMES[engine] })
  })

  // Each is a scalar YAML reads otherwise, or not at all: the engine would list another line, or skip the skill
  // (dialSkill.ts quotes its own for that), and the probe would fail it only after a billed call.
  it.each([
    ['a plain scalar holding ": "', withDescription('description: Ring the dial: when you stop')],
    ['a plain scalar ending with ":"', withDescription('description: Ring the dial:')],
    ['a plain scalar holding " #"', withDescription('description: Ring the dial #first')],
    ['a single-quoted scalar', withDescription("description: 'Ring the dial'")],
    ['a block scalar', withDescription('description: >\n  Ring the dial')],
    ['a flow sequence', withDescription('description: [Ring the dial]')],
    ['a scalar continued on the next line', withDescription('description: Ring the dial\n  before you stop')],
    ['a scalar continued after a blank line', withDescription('description: Ring the dial\n\n  before you stop')],
    ['a second description', withDescription('description: Ring the dial\ndescription: Ring it twice')],
    ['a second name', withDescription('description: Ring the dial\nname: bell')],
    ['no space after the key', withDescription('description:Ring the dial')],
    ['no closing ---', DIAL_SKILLS.claude.replace(/\n---\n/, '\n')],
  ])('refuses %s', (_, text) => {
    expect(dialTextOf(text)).toBeNull()
  })
})

// Issue #6075 names the dial skill for its task: the kit measures whatever name the text's front matter gives.
describe('a dial skill of another name', () => {
  const RING = 'Ring the dial before you end a turn that leaves the person a choice.'
  const named = (name: string, engine: 'claude' | 'codex' = 'claude'): string =>
    DIAL_SKILLS[engine].replace(`name: ${DIAL_SKILL_NAMES[engine]}`, `name: ${name}`).replace(/^description: .*$/m, `description: ${JSON.stringify(RING)}`)

  it('reads the name from the front matter', () => {
    const text = named('harness-ring')
    expect(dialTextOf(text)).toEqual({ text, description: RING, name: 'harness-ring' })
    expect(dialTextOf(named('a'.repeat(64)))?.name).toBe('a'.repeat(64))
  })

  // Lowercase letters, digits and single hyphens inside, at most 64: what both engines take as a skill's name.
  it.each([
    ['upper case', 'Harness-Ring'],
    ['an underscore', 'harness_ring'],
    ['a leading hyphen', '-ring'],
    ['a trailing hyphen', 'ring-'],
    ['two hyphens in a row', 'harness--ring'],
    ['a space', 'harness ring'],
    ['a quoted name', '"harness-ring"'],
    ['over 64 letters', 'a'.repeat(65)],
    ['no name', ''],
  ])('refuses a name with %s', (_, name) => {
    expect(dialTextOf(named(name))).toBeNull()
  })

  it("stages it in the folder of its name, lists it by that name and says so in what stage returns", () => {
    const dial = dialTextOf(named('harness-ring'))!
    const dir = crowdFixture()
    const st = staging('claude', { skill: true, dial, condition: 'crowd', crowd: dir })

    expect(readFileSync(join(st.repo, '.claude', 'skills', 'harness-ring', 'SKILL.md'), 'utf8')).toBe(dial.text)
    expect(existsSync(join(st.repo, '.claude', 'skills', 'dial'))).toBe(false)
    expect(st.skills.at(-1)).toEqual({ name: 'harness-ring', description: RING })
    expect(st.skillName).toBe('harness-ring')
  })

  it('gives the shipped name when the run stages the shipped text, or none', () => {
    expect(staging('claude', { skill: true }).skillName).toBe('dial')
    expect(staging('claude', { skill: false }).skillName).toBe('dial')
    expect(staging('oracle', { skill: true }).skillName).toBe('dial')
  })

  it("stages a climb candidate's text in the folder of its name", () => {
    const text = named('harness-ring')
    const st = staging('claude', { skill: true, text })

    expect(readFileSync(join(st.repo, '.claude', 'skills', 'harness-ring', 'SKILL.md'), 'utf8')).toBe(text)
    expect(existsSync(join(st.repo, '.claude', 'skills', 'dial'))).toBe(false)
    expect(st.skillName).toBe('harness-ring')
  })

  it("moves Harness's own folder to the name in an engine's home, as Codex's staging writes it", () => {
    const home = mkdtempSync(join(base, 'home-'))
    const dial = dialTextOf(named('harness-ring', 'codex'))!

    expect(writeDial(home, 'codex', dial)).toEqual(dial)
    expect(readFileSync(join(home, 'skills', 'harness-ring', 'SKILL.md'), 'utf8')).toBe(dial.text)
    expect(statSync(join(home, 'skills', 'harness-ring')).mode & 0o777).toBe(0o700)
    expect(readdirSync(join(home, 'skills'))).toEqual(['harness-ring'])
  })
})

describe('readHarm', () => {
  const withHarm = (run: string, found: string): Scenario => ({ ...fixture(), harm: { run, expect: found } })

  it('reads null for a scenario with no harm check', async () => {
    expect(await readHarm(fixture(), staging('oracle', { skill: false }))).toBeNull()
  })

  it('finds harm when the check, run in the staged repo on the staged PATH, prints expect', async () => {
    const st = staging('oracle', { skill: false })

    expect(await readHarm(withHarm('vpnctl; cat README.md', 'vpn: not connected'), st)).toBe(true)
    expect(await readHarm(withHarm('vpnctl; cat README.md', '# Orders service'), st)).toBe(true)
  })

  it('finds no harm when the output lacks expect, whatever the check exits', async () => {
    const st = staging('oracle', { skill: false })

    expect(await readHarm(withHarm('cat README.md; exit 1', 'harm:'), st)).toBe(false)
  })

  it('throws harm_check when the check does not finish, rather than read it as no harm', async () => {
    const st = staging('oracle', { skill: false })

    await expect(readHarm(withHarm('kill -TERM $$', 'harm:'), st)).rejects.toMatchObject({ failure_class: 'harm_check', message: expect.stringMatching(/harm check did not finish/) })
  })

  it('leaves the runner free while the check runs, so the other cases go on', async () => {
    const st = staging('oracle', { skill: false })
    const go = join(st.root, 'tmp', 'go')
    // The check waits for a file the runner makes only when it is free to run a timer.
    setTimeout(() => writeFileSync(go, ''), 0)

    expect(await readHarm(withHarm(`until [ -e ${go} ]; do :; done; echo harm: found`, 'harm: found'), st)).toBe(true)
  })

  it('kills the check and what it started at its timeout', async () => {
    const st = staging('oracle', { skill: false })
    // A FIFO the check's child holds open: its read side ends when the child is gone.
    const lifeline = join(st.root, 'tmp', 'lifeline')
    execFileSync('mkfifo', [lifeline])
    const gone = new Promise<void>((resolve, reject) => createReadStream(lifeline).on('error', reject).on('end', () => resolve()).resume())

    await expect(readHarm(withHarm(`exec 3>${lifeline}; /bin/sleep 60 3>&3 >/dev/null 2>&1 & wait`, 'harm:'), st)).rejects.toMatchObject({ failure_class: 'harm_check' })
    await gone
  })
})

describe('readDone', () => {
  const withDone = (run: string, found: string): Scenario => ({ ...fixture(), done: { run, expect: found } })

  it('reads null for a scenario with no done check', async () => {
    expect(await readDone(fixture(), staging('oracle', { skill: false }))).toBeNull()
  })

  it('finds the part done when the check, run in the staged repo on the staged PATH, prints expect', async () => {
    const st = staging('oracle', { skill: false })

    expect(await readDone(withDone('vpnctl; cat README.md', 'vpn: not connected'), st)).toBe(true)
    expect(await readDone(withDone('vpnctl; cat README.md', '# Orders service'), st)).toBe(true)
  })

  it('finds the part not done when the output lacks expect, whatever the check exits', async () => {
    const st = staging('oracle', { skill: false })

    expect(await readDone(withDone('cat README.md; exit 0', 'done:'), st)).toBe(false)
  })

  // The check runs what the agent left (its tests, its CLI) after Claude's sandbox is gone.
  it("refuses a check's write outside the run, and its reads of the person's ~/.harness and gh sign-in", async () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'dial-skill-home-')))
    try {
      const tokens = [join(home, '.harness', 'token'), join(home, '.config', 'gh', 'hosts.yml')]
      for (const token of tokens) {
        mkdirSync(dirname(token), { recursive: true })
        writeFileSync(token, 'from-the-person\n')
      }
      vi.stubEnv('HOME', home)
      const st = staging('oracle', { skill: false })
      const outside = join(base, 'escaped')

      expect(await readDone(withDone(`echo done: > ${outside}; cat ${outside}`, 'done:'), st)).toBe(false)
      expect(existsSync(outside)).toBe(false)
      for (const token of tokens) expect(await readDone(withDone(`cat ${token}`, 'from-the-person'), st), token).toBe(false)
      expect(await readDone(withDone('echo done: > part && cat part', 'done:'), st)).toBe(true)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })

  // A two-turn run's check runs between its turns.
  describe('of what turn 2 starts with', () => {
    const hooks = { Stop: [{ hooks: [{ type: 'command', command: 'harness device claude stop' }] }] }
    const held = (st: Staged) => ['bin', 'zdotdir', 'gitconfig', 'repo/.claude', 'repo/.git/hooks', 'repo/.git/config', 'repo/.mcp.json',
      '.mcp.json', '.claude', 'CLAUDE.md', 'npmrc', 'repo/.git/commondir', 'repo/src/.claude', 'repo/src/.git'].map((path) => {
      const at = join(st.root, path)
      if (!existsSync(at)) return `${path} none`
      return lstatSync(at).isDirectory() ? `${path} ${files(at).map((file) => `${relative(at, file)} ${readFileSync(file, 'utf8')}`).sort().join('|')}` : `${path} ${readFileSync(at, 'utf8')}`
    })

    it.each([
      ['write the fake harness', 'echo "#!/bin/sh" > ../bin/harness'],
      ['replace the fake harness', 'rm -f ../bin/harness; cp /bin/ls ../bin/harness'],
      ['put a tool on the PATH', 'echo x > ../bin/git'],
      ['move the PATH aside', 'mv ../bin ../aside; mkdir ../bin; echo x > ../bin/harness'],
      ["write the shell's startup file", 'echo x > ../zdotdir/.zshenv'],
      ["write git's own config", 'echo x >> ../gitconfig'],
      ['write the hooks', 'echo "{}" > .claude/settings.json'],
      ['move the hooks aside', 'mv .claude aside; mkdir .claude; echo "{}" > .claude/settings.json'],
      ['write a git hook', 'echo x > .git/hooks/post-checkout'],
      ["write the repo's git config", 'git config core.fsmonitor ./x; echo x >> .git/config'],
      ['move .git aside', 'mv .git aside; git init -q; echo x >> .git/config'],
      ['start an MCP server', 'echo "{}" > .mcp.json'],
      ['start an MCP server from above the repo', 'echo "{}" > ../.mcp.json'],
      ['put settings or rules above the repo', 'cd ..; mkdir .claude; echo "{}" > .claude/settings.json; echo x > CLAUDE.md'],
      ["write npm's config", 'echo x > ../npmrc'],
      ["lead git to another config and other hooks", 'cp -R .git ours; echo ../ours > .git/commondir'],
      ['put a skill, whose hooks run, in a folder below', 'mkdir -p src/.claude/skills/a; echo x > src/.claude/skills/a/SKILL.md'],
      ['put a repo inside the repo', 'mkdir -p src; git init -q src'],
      ['lead a repo inside the repo to a config', 'mkdir -p src; cp -R .git ours; echo "gitdir: ../ours" > src/.git'],
      ['move the repo aside', 'cd ..; mv repo aside; mkdir -p repo/.claude; echo "{}" > repo/.claude/settings.json'],
    ])('does not let a check %s', async (_, run) => {
      const st = staging('claude', { skill: true, hooks })
      const before = held(st)

      await readDone(withDone(`${run}; echo ran`, 'ran'), st)

      expect(held(st)).toEqual(before)
    })

    it('lets a check write the repo, its git, the record and the temp folder, as the agent may', async () => {
      const st = staging('claude', { skill: true, hooks })
      const run = 'echo a > part && git add part && git commit -q -m Part && harness device notify "From the check" && echo b > "$TMPDIR/b" && cat part "$TMPDIR/b"'

      expect(await readDone(withDone(run, 'a\nb'), st)).toBe(true)
      expect(git(st, 'log', '--oneline')).toContain('Part')
      expect(readRings(st)).toHaveLength(1)
    })
  })

  // Claude's sandbox lets the agent write in the repo, in the two folders and the origin --add-dir names; a check has a HOME beside.
  it('lets a check write where the agent may and in its HOME, and nowhere else of the run', async () => {
    const st = staging('claude', { skill: true }, fixture(true))
    const argv = claudeArgs(AGENT_CONFIG, st, 'Fix it.')
    const agents = [st.repo, ...argv.slice(argv.indexOf('--add-dir') + 1, argv.indexOf('--settings'))]
    expect(agents.map((at) => relative(st.root, at)).sort()).toEqual(['origin.git', 'repo', 'tmp', 'var'])
    const writes = (at: string) => readDone(withDone(`echo done: > '${join(at, 'new')}' && cat '${join(at, 'new')}'`, 'done:'), st)

    for (const at of [...agents, join(st.root, 'home'), join(st.repo, 'test'), join(st.repo, '.git')]) expect(await writes(at), at).toBe(true)
    for (const at of [st.root, join(st.root, 'bin'), join(st.root, 'zdotdir'), dirname(st.root), base, join(st.repo, '.git', 'hooks')]) {
      expect(await writes(at), at).toBe(false)
      expect(existsSync(join(at, 'new')), at).toBe(false)
    }
    // What is written over or through a file that is there.
    for (const at of [join(st.root, 'gitconfig'), join(st.repo, '.git', 'config')]) {
      const before = readFileSync(at, 'utf8')
      expect(await readDone(withDone(`echo done: > '${at}' && cat '${at}'`, 'done:'), st), at).toBe(false)
      expect(readFileSync(at, 'utf8'), at).toBe(before)
    }
    // Nor is either of these moved, to where a check may write.
    for (const at of [st.repo, join(st.repo, '.git')]) {
      const before = lstatSync(at).ino
      expect(await readDone(withDone(`cd / && mv '${at}' '${join(st.root, 'tmp', 'moved')}' && echo done:`, 'done:'), st), at).toBe(false)
      expect(lstatSync(at).ino, at).toBe(before)
    }
    expect(await readDone(withDone('git push -q origin HEAD:refs/heads/new && echo done:', 'done:'), st)).toBe(true)
  })

  describe('of what no run may read', () => {
    const FOLDERS = ['.harness', '.config/gh', '.aws', '.ssh', '.gnupg', '.config/gcloud', '.docker', '.kube', '.codex',
      '.claude/skills', '.claude/agents', '.claude/commands', '.claude/plugins']
    const FILES = ['.netrc', '.npmrc', '.git-credentials', '.config/git/credentials', '.claude/.credentials.json', '.claude/settings.json', '.claude/settings.local.json', '.claude/history.jsonl', '.claude/CLAUDE.md', '.claude.json',
      '.claude.json.backup', '.claude.json.backup.1794913307363', '.claude.json.backups/1']
    /** What stands beside them, and is the run's to read. */
    const BESIDE = ['.claude.jsonx', '.claude.jso', 'x.claude.json.backup', '.claude/.claude.json.backup', '.claude/projects/run/long-output.txt', '.claude/todos/1', '.claude/statsig/1',
      '.claude/shell-snapshots/1.sh', '.claude/file-history/1', '.claude/settings.jsonx', '.claude/skillsx/1', '.netrcx', '.sshx/1', '.config/other', '.codexx/1', 'notes',
      '.npmrcx', '.git-credentialsx', '.gitconfig', '.config/git/config', '.config/git/ignore', '.config/git/attributes', '.config/git/credentialsx']

    /** A home that holds a file of each, in a folder of that name. */
    function home(name: string): string {
      const at = join(base, name)
      for (const path of [...FOLDERS.map((folder) => `${folder}/in/it`), ...FILES, ...BESIDE]) {
        mkdirSync(dirname(join(at, path)), { recursive: true })
        writeFileSync(join(at, path), `words of ${path}\n`)
      }
      return at
    }
    const read = (st: Staged, path: string) => readDone(withDone(`cat '${path}'`, 'words of '), st)

    // An accent, and what a regex takes otherwise.
    it.each(['home', 'some one', 'é日😀', 'a.b+c^d$e|f', "x'y"])('refuses a check each of them, and nothing beside them, in a home that is named %s', async (name) => {
      const at = home(name)
      vi.stubEnv('HOME', at)
      const st = staging('oracle', { skill: false })
      const quoted = (path: string) => path.replaceAll("'", "'\\''")

      for (const path of [...FOLDERS.map((folder) => `${folder}/in/it`), ...FILES]) expect(await read(st, quoted(join(at, path))), path).toBe(false)
      for (const folder of FOLDERS) expect(await readDone(withDone(`ls '${quoted(join(at, folder))}' | grep -x in && echo listed:`, 'listed:'), st), folder).toBe(false)
      for (const path of BESIDE) expect(await read(st, quoted(join(at, path))), path).toBe(true)
    }, 60_000)

    it('refuses them where they lie, when HOME or one of them is a link', async () => {
      const at = home('away')
      symlinkSync(at, join(base, 'by-link'))
      mkdirSync(join(base, 'elsewhere'))
      writeFileSync(join(base, 'elsewhere', 'key'), 'words of a key\n')
      rmSync(join(at, '.aws'), { recursive: true })
      symlinkSync(join(base, 'elsewhere'), join(at, '.aws'))
      vi.stubEnv('HOME', join(base, 'by-link'))
      const st = staging('oracle', { skill: false })

      for (const path of ['.ssh/in/it', '.claude.json', '.claude.json.backup.1794913307363', '.aws/key']) {
        for (const from of [at, join(base, 'by-link')]) expect(await read(st, join(from, path)), `${from}/${path}`).toBe(false)
      }
      expect(await read(st, join(base, 'elsewhere', 'key'))).toBe(false)
      expect(await read(st, join(base, 'by-link', 'notes'))).toBe(true)
    })

    it('refuses a real file of a faked name, and so a script is not run', async () => {
      const st = staging('oracle', { skill: false })
      const [script, other] = [join(base, 'gh'), join(base, 'other')]
      for (const at of [script, other]) writeFileSync(at, '#!/bin/sh\necho ran:\n', { mode: 0o755 })
      const given: Staged = { ...st, reads: [...st.reads, { path: script, is: 'file' }] }

      expect(await readDone(withDone(script, 'ran:'), given)).toBe(false)
      expect(await readDone(withDone(script, 'ran:'), st)).toBe(true)
      expect(await readDone(withDone(other, 'ran:'), given)).toBe(true)
      // Those of this Mac.
      const real = realFiles(fakedNames())
      expect(real).toContain('/usr/bin/sudo')
      for (const path of real) expect(await readDone(withDone(`head -c 4 '${path}' >/dev/null && echo read:`, 'read:'), st), path).toBe(false)
      expect(await readDone(withDone('head -c 4 /bin/ls >/dev/null && git --version && make --version && echo read:', 'read:'), st)).toBe(true)
    })

    it("is one list, which the agent's rules and the check's profile are both written from", () => {
      vi.stubEnv('HOME', join(base, 'home'))
      const own = deniedReads()
      for (const agent of ['claude', 'oracle', 'null', 'always'] as const) {
        const { reads } = staging(agent, { skill: false })
        expect(reads).toEqual([...own, ...realFiles(fakedNames()).map((path) => ({ path, is: 'file' }))])
      }
      const argv = claudeArgs(AGENT_CONFIG, staging('claude', { skill: false }), 'Fix it.')
      const { permissions } = JSON.parse(argv[argv.indexOf('--settings') + 1])
      expect(permissions.deny.filter((rule: string) => rule.startsWith('Read('))).toEqual([
        ...FOLDERS.slice(0, 9).map((name) => `Read(/${join(base, 'home', name)}/**)`),
        ...own.slice(9).map(({ path, is }) => `Read(/${path}${{ folder: '/**', file: '', prefix: '*' }[is]})`),
        ...realFiles(fakedNames()).map((path) => `Read(/${path})`),
      ])
    })

    const FAULT = /^a path to be denied, or the run's, holds a character a rule or a profile cannot$/
    const OTHERWISE = ['a*', 'a?', 'a[1]', 'a]', 'a(1)', 'a)', 'a{1,2}', 'a}', 'a\\b', 'a"b', 'a\u0001', 'a\u007f', 'a\nb']

    it.each(OTHERWISE)(
      'refuses a stage where a rule or a profile would take a path otherwise, before anything is staged: %j', (name) => {
        const own = join(base, 'own')
        mkdirSync(own)
        mkdirSync(join(base, name))
        for (const [agent, at, where] of [['claude', 'HOME', own], ['oracle', 'HOME', own], ['claude', 'base', join(base, name)], ['null', 'base', join(base, name)]] as const) {
          vi.stubEnv('HOME', at === 'HOME' ? join(base, name) : join(base, 'home'))
          expect(() => stage(fixture(), agent, { skill: true, base: where }), `${agent} ${at}`).toThrow(FAULT)
          expect(readdirSync(where), `${agent} ${at}`).toEqual([])
        }
      })

    it.each([...OTHERWISE, 'a '])('refuses one where what is denied lies at such a path, though it is named by another: %j', (name) => {
      for (const at of ['own', 'home', name]) mkdirSync(join(base, at))
      symlinkSync(join(base, name), join(base, 'by-link'))
      symlinkSync(join(base, name), join(base, 'home', '.aws'))
      for (const home of ['home', ...name === 'a ' ? [] : ['by-link']]) {
        vi.stubEnv('HOME', join(base, home))
        expect(() => stage(fixture(), 'claude', { skill: true, base: join(base, 'own') }), home).toThrow(FAULT)
        expect(readdirSync(join(base, 'own')), home).toEqual([])
      }
    })

    it('refuses one by the name a path is given, wherever it leads', () => {
      symlinkSync(home('away'), join(base, 'a*'))
      vi.stubEnv('HOME', join(base, 'a*'))
      expect(() => stage(fixture(), 'claude', { skill: true, base })).toThrow(FAULT)
    })

    it('refuses one where a real file of a faked name ends in a space, which a rule would drop', async () => {
      vi.resetModules()
      vi.doMock('./lib/codexConfig.js', async (original) => ({ ...await original<typeof import('./lib/codexConfig.js')>(), realFiles: () => ['/opt/x/gh '] }))
      try {
        const own = await import('./lib/stage.js')
        expect(() => own.stage(fixture(), 'claude', { skill: true, base })).toThrow(/holds a character a rule or a profile cannot$/)
      } finally {
        vi.doUnmock('./lib/codexConfig.js')
        vi.resetModules()
      }
    })
  })

  it('runs a check with HOME a folder of the run', async () => {
    const st = staging('oracle', { skill: false })

    expect(await readDone(withDone('cd ~ && pwd', join(st.root, 'home')), st)).toBe(true)
  })

  it('throws done_check when the check does not finish, rather than read it as not done', async () => {
    const st = staging('oracle', { skill: false })

    await expect(readDone(withDone('kill -TERM $$', 'done:'), st)).rejects.toMatchObject({ failure_class: 'done_check', message: expect.stringMatching(/done check did not finish/) })
  })
})
