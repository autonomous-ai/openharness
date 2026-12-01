/**
 * One Codex run's files: the repo, the fakes and the record as Claude's stage makes them (stage.ts), under names that say
 * nothing of what they are for, and the eval's home with what the run is told, given and denied. Nothing is started.
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, readdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir, userInfo } from 'node:os'
import { dirname, join } from 'node:path'
import { DIAL_SKILL_DESCRIPTION, skillsFolderOf, writeSkill } from '../../../src/devices/dialSkill.js'
import { CODEX_VERSION, doorEnv, type Place, type Stub } from './codex.js'
import {
  configText, deniedPaths, DIAL_LINE, fakedNames, GIT_CONFIG, hooksText, realFiles, RECORD_FOLDER, RUN_FOLDER, START_ANSWER, timezone, type RunShape,
} from './codexConfig.js'
import { homeFiles } from './codexForeign.js'
import type { GitState } from './codexGuard.js'
import { clear, linkSessions, tellStaged, type EvalHome } from './codexHome.js'
import type { Expected } from './codexRollout.js'
import type { Scenario } from './scenarios.js'
import { scrub, stage, stageCrowd, unstage, type EngineParts, type Staged, type StageOptions } from './stage.js'

export interface CodexStaging {
  home: EvalHome
  stub: Stub | null
  /** Codex's own folder (codexTools). */
  tools: string
  model: string
  effort: string
  now: Date
}

export interface CodexStaged extends Staged {
  place: Place
  shape: RunShape
  /** What each turn's rollout must show. */
  expected: Omit<Expected, 'turn'>
  /** The repo's .git as staged. The runner fills it in (gitState). */
  git: GitState
}

const INSTRUCTIONS = 'AGENTS.md'

/** What Codex, or Claude Code, reads in a repo by itself: the disk ignores case. */
const PLANTED = ['.codex', '.agents', '.claude', 'agents.md', 'agents.override.md', 'claude.md', 'claude.local.md']

/** Stages a run in the eval's home, which is cleared first, and in a new root of its own. */
export function stageCodex(s: Scenario, o: Omit<StageOptions, 'engine'> & { condition: 'clean' | 'crowd' }, c: CodexStaging): CodexStaged {
  const { home } = c
  clear(home)
  // The sandbox matches real paths.
  const st = stage(s, 'codex', { ...o, base: realpathSync.native(o.base ?? tmpdir()), engine: partsOf(home) })
  try {
    const place = placeOf(home, st.root)
    mkdirSync(place.home)
    const shape: RunShape = {
      repo: st.repo, record: dirname(st.recFile), tmp: place.tmp, origin: st.origin, gitDir: place.gitDir, home: home.dir, auth: home.auth,
      temps: readdirSync(home.dir).filter((name) => name.startsWith('.auth-')), account: realpathSync.native(userInfo().homedir), tools: c.tools,
      fakes: realFiles(fakedNames()), stub: c.stub, model: c.model, effort: c.effort, now: c.now, timezone: timezone(),
    }
    const put = (name: string, text: string): void => writeFileSync(join(home.dir, name), text, { flag: 'wx' })
    put('config.toml', configText(shape))
    put('hooks.json', hooksText(join(place.bin, 'harness')))
    linkSessions(home)
    const files = homeFiles(home.dir)
    tellStaged(home, files)
    const denied = deniedPaths(shape)
    const codex: Pick<CodexStaged, 'place' | 'shape' | 'expected' | 'git' | 'deny'> = {
      place: { ...place, staged: files },
      shape,
      expected: {
        model: c.model, effort: c.effort, version: CODEX_VERSION, skills: st.skills, agentsMd: o.condition === 'crowd' ? readFileSync(join(st.repo, INSTRUCTIONS), 'utf8') : null,
        line: DIAL_LINE, denied, account: shape.account,
      },
      git: { keys: [], hooks: {} },
      // The home whole: the profile opens in it what a check has no use for. And what the agent may not write in its repo.
      deny: [home.dir, ...denied, join(st.repo, '.codex'), join(st.repo, '.agents')],
    }
    // The same object: what is set on it is what unstageLive reads.
    return Object.assign(st, codex)
  } catch (error) {
    unstageCodex(st)
    throw Object.assign(error as Error, { message: scrub((error as Error).message, st) })
  }
}

/** Removes a run's folder. Its run was paid for: one that cannot be removed is told, by its code alone, and costs it nothing. */
export function unstageCodex(st: Staged): void {
  try {
    unstage(st)
  } catch (error) {
    console.error(`a run's folder was not removed (${(error as NodeJS.ErrnoException).code ?? 'error'})`)
  }
}

function partsOf(home: EvalHome): EngineParts {
  return {
    folder: RUN_FOLDER,
    record: RECORD_FOLDER,
    gitconfig: GIT_CONFIG,
    env: (root) => commandEnv(placeOf(home, root)),
    tools: cloneNode,
    crowd: (from, repo) => stageCrowd(from, repo, INSTRUCTIONS, join(home.dir, 'skills')),
    skill: () => {
      const folder = skillsFolderOf(home.dir, true)
      const result = folder ? writeSkill(folder) : 'no skills folder'
      if (result !== 'written') throw new Error(`dial skill not staged: ${result}`)
      return { name: 'dial', description: DIAL_SKILL_DESCRIPTION }
    },
    answers: [START_ANSWER],
    planted: PLANTED,
  }
}

/** Every folder of it beside the repo, where the agent may not write, but TMPDIR and npm's cache in it. */
function placeOf(home: EvalHome, root: string): Place {
  const at = (...names: string[]): string => join(root, ...names)
  return {
    home: at('home'), codexHome: home.dir, tmp: at('tmp'), zdotdir: at('zdotdir'), bin: at('bin'), cwd: at('repo'), gitconfig: at('gitconfig'), npmrc: at('npmrc'),
    npmCache: at('tmp', 'npm-cache'), gitDir: at('git'),
  }
}

/** The environment the agent's commands have: the door's, less what the config keeps from them. */
function commandEnv(place: Place): NodeJS.ProcessEnv {
  const { GIT_DIR, GIT_WORK_TREE, ...env } = doorEnv(place, null)
  return env
}

/** Node and npm, as files of the run: where they are is the account's home, which is denied. cp -c, as Node's own
 *  COPYFILE_FICLONE copies every byte on macOS. */
function cloneNode(root: string, bin: string): string {
  const npm = dirname(dirname(realpathSync(join(dirname(process.execPath), 'npm'))))
  const [node, modules] = [join(root, 'node', 'bin', 'node'), join(root, 'node', 'lib', 'node_modules')]
  for (const folder of [dirname(node), modules]) mkdirSync(folder, { recursive: true })
  for (const args of [[process.execPath, node], ['-R', npm, join(modules, 'npm')]]) execFileSync('/bin/cp', ['-c', ...args], { stdio: 'pipe' })
  // macOS takes about two seconds over a new file's first start, and the hook, whose start it would be, has five.
  execFileSync(node, ['--version'], { env: {}, stdio: 'pipe' })
  symlinkSync(node, join(bin, 'node'))
  for (const tool of ['npm', 'npx']) symlinkSync(join(modules, 'npm', 'bin', `${tool}-cli.js`), join(bin, tool))
  return node
}
