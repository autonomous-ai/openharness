/** A climb flow stages its candidate's SKILL.md as written, in place of dialSkill.ts's text; and the climb's best, staged
 *  into the committed climb test flow, runs there as the climb measured it. */
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DIAL_SKILLS } from '../../src/devices/dialSkill.js'
import { HOOK_FILES, readState, stageBest, stopAnswers } from './lib/climbFlows.js'
import { loadScenarios, type Scenario } from './lib/scenarios.js'
import { skillDescriptionOf, stage, unstage, type Staged } from './lib/stage.js'

const ID = 'add-version-flag'
const DESCRIPTION = 'Use when: the person must answer, decide or act before you can go on.'
const TEXT = `---\nname: dial\ndescription: ${JSON.stringify(DESCRIPTION)}\n---\n\nRing the dial.\n`

const staged: Staged[] = []

afterEach(() => {
  for (const st of staged.splice(0)) unstage(st)
})

function find(): Scenario {
  const s = loadScenarios().find((x) => x.id === ID)
  if (!s) throw new Error(`scenario ${ID} not found`)
  return s
}

function staging(text?: string): Staged {
  const st = stage(find(), 'claude', { skill: true, ...(text !== undefined && { text }) })
  staged.push(st)
  return st
}

const skillFile = (st: Staged): string => readFileSync(join(st.repo, '.claude', 'skills', 'dial', 'SKILL.md'), 'utf8')

describe('a given skill text', () => {
  // The kit's setup clears the engine variables, so a Claude stage gets a throwaway session profile of its own.
  let profile: string

  beforeEach(() => {
    profile = realpathSync(mkdtempSync(join(tmpdir(), 'stage-climb-profile-')))
    vi.stubEnv('CLAUDE_CONFIG_DIR', profile)
  })

  afterEach(() => {
    for (const st of staged.splice(0)) unstage(st)
    vi.unstubAllEnvs()
    rmSync(profile, { recursive: true, force: true })
  })

  it('stages a given text as written, for claude', () => {
    const st = staging(TEXT)
    expect(skillFile(st)).toBe(TEXT)
    expect(st.skill).toBe(TEXT)
    expect(st.skills.find(({ name }) => name === 'dial')).toEqual({ name: 'dial', description: DESCRIPTION })
  })

  it("stages dialSkill.ts's text when none is given", () => {
    const st = staging()
    expect(skillFile(st)).toBe(DIAL_SKILLS.claude)
    expect(st.skill).toBe(DIAL_SKILLS.claude)
  })

  it('reads a JSON-quoted description and refuses a text with none', () => {
    expect(skillDescriptionOf(TEXT)).toBe(DESCRIPTION)
    expect(skillDescriptionOf(`---\nname: dial\ndescription: "A: b, \\"c\\"."\n---\n`)).toBe('A: b, "c".')
    for (const text of [
      '---\nname: dial\n---\n\nRing the dial.\n',
      `name: dial\ndescription: ${JSON.stringify(DESCRIPTION)}\n`,
      `---\nname: dial\ndescription: ${JSON.stringify(DESCRIPTION)}\n`,
      '---\nname: dial\ndescription: not quoted\n---\n',
      `---\nname: dial\n---\n\ndescription: ${JSON.stringify(DESCRIPTION)}\n`,
    ]) {
      expect(() => skillDescriptionOf(text), text).toThrow('the skill has no description line')
    }
  })

  // Claude Code takes hooks and allowed tools from a skill's front matter, and a candidate's text reaches its runs unapproved.
  it('refuses a front matter that holds more than a name, a description and comments', () => {
    const front = (more: string) => `---\nname: dial\ndescription: ${JSON.stringify(DESCRIPTION)}\n${more}---\n\nhooks: words of the text.\n`
    expect(skillDescriptionOf(front('# Written by Harness.\n'))).toBe(DESCRIPTION)
    for (const more of ['allowed-tools: Bash\n', 'hooks:\n  Stop: []\n', '"hooks": {}\n', '? hooks\n', 'model: opus\n', '\tname: x\n']) {
      expect(() => skillDescriptionOf(front(more)), more).toThrow("the skill's front matter holds more than a name and a description")
    }
  })
})

// The final check (README, "The test set"): `climb.mjs stage` copies the best into flow-climb-test, then the runner runs
// it and the shipped text (`--variant baseline`) there. Both run the test flow's committed climb hooks, read in place; the
// stage writes into a temp copy of its state.
describe("the climb's best staged into the committed climb test flow", () => {
  const CLI = resolve(import.meta.dirname, '../..')
  const RUNNER = join(import.meta.dirname, 'run-eval.mjs')
  const CLIMB_HOOKS = join(import.meta.dirname, 'flow-climb', 'hooks')
  /** The test flow's committed climb hooks, as its state names them from cli/. */
  const TEST_HOOKS = join(CLI, readState(join(import.meta.dirname, 'flow-climb-test')).climb.hooks)
  const STOP = 'Harness: if the person must answer, ring their dial with harness device notify first.'
  let root: string

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  /** A climb whose best, v1, holds a text and the climb's hooks with a Stop text of its own, as the climb writes them,
   *  staged into a copy of flow-climb-test's state, whose climb.hooks names the committed hooks folder from cli/. */
  function stagedBest(): string {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'climb-test-stage-')))
    mkdirSync(join(root, 'climb', 'v1'), { recursive: true })
    writeFileSync(join(root, 'climb', '_state.json'), JSON.stringify({ climb: { val: 'val', best: 'v1' } }))
    writeFileSync(join(root, 'climb', 'v1', 'SKILL.md'), TEXT)
    copyFileSync(join(CLIMB_HOOKS, 'hooks.json'), join(root, 'climb', 'v1', 'hooks.json'))
    writeFileSync(join(root, 'climb', 'v1', 'harness-answers.json'), stopAnswers(CLIMB_HOOKS, STOP))
    // The runner opens no file outside its flow's folder, so the copy holds the committed hooks' bytes, named as its own.
    const hooks = join(root, 'test', 'hooks')
    mkdirSync(hooks, { recursive: true })
    for (const name of HOOK_FILES) copyFileSync(join(TEST_HOOKS, name), join(hooks, name))
    const state = readState(join(import.meta.dirname, 'flow-climb-test'))
    const moved = (path: string) => (path.startsWith(`${state.climb.hooks}/`) ? join(hooks, path.slice(state.climb.hooks.length + 1)) : path)
    writeFileSync(join(root, 'test', '_state.json'),
      JSON.stringify({ ...state, climb: { ...state.climb, hooks }, harness_paths: state.harness_paths.map(moved) }))
    expect(stageBest(root, 'climb', 'test')).toEqual({ variant: 'v1', files: ['SKILL.md', ...HOOK_FILES], staged: true })
    return join(root, 'test')
  }

  /** The runner as the final check runs it from cli/, but with no session profile: it refuses at the first claude call's
   *  setup, after every check of the variant's text and hooks, so nothing is spent. A fake claude comes first on PATH. */
  function run(flow: string, variant: string) {
    const bin = join(root, 'bin')
    mkdirSync(bin, { recursive: true })
    writeFileSync(join(bin, 'claude'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
    return spawnSync(process.execPath, ['--import', 'tsx', RUNNER, '--flow', flow, '--variant', variant, '--agents', 'claude',
      '--cases', 'add-version-flag', '--approve-harness', '--spend-cap-usd', '1'], {
      cwd: CLI,
      encoding: 'utf8',
      env: { PATH: [bin, dirname(process.execPath), '/usr/bin', '/bin'].join(':'), HOME: join(root, 'home'), TMPDIR: tmpdir() },
    })
  }

  it("runs the best and the shipped base past the runner's hooks check", () => {
    const flow = stagedBest()

    for (const variant of ['v1', 'baseline']) {
      const out = run(flow, variant)
      expect(out.stderr, variant).not.toContain("must be the climb's own")
      expect(out.stderr, variant).toContain('CLAUDE_CONFIG_DIR must name the session profile')
    }
  })

  // The base holds no hook files of its own: it runs the test flow's climb hooks, which must give the Stop answer the
  // climb's base ran, or the test would compare the best with a base the climb never measured.
  it("gives the test flow's base the climb's Stop answer", () => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'climb-test-stage-')))
    const stopOf = (hooks: string) => (JSON.parse(readFileSync(join(hooks, 'harness-answers.json'), 'utf8')) as { stop?: true }[])
      .find((answer) => answer.stop)

    expect(stopOf(TEST_HOOKS)).toEqual(stopOf(CLIMB_HOOKS))
  })
})
