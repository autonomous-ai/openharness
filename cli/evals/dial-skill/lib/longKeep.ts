/**
 * The copies of a long case's run (docs/plans/2026-12-19-dial-long-sessions-plan.md, Decision 6): each step begins from one
 * and goes back to the path the run had, as the transcript holds paths. Whole folders are removed here, some of them in the
 * person's profile, and a kept.json names them: each path is checked before anything goes, and what fails is refused with
 * nothing removed.
 *
 * A copy is a whole one or none. It is written as `<name>.part` and renamed, and it goes by that name too, so a process
 * killed at any step leaves a copy to go on from; a `.part` is never read and goes with the next copy.
 */
import { cpSync, existsSync, lstatSync, readdirSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync, writeFileSync, type CopySyncOptions } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import type { Usage } from './parse.js'
import { LONG_TURNS } from './scenarios.js'
import { endSession, RECORD_FOLDER, RUN_FOLDER, sessionPaths, track, UUID, type Staged } from './stage.js'

/** The copies a case's endings begin from, which stay until the case is done. */
export const POINTS = ['10', '20', '40', '40c'] as const
export type Point = typeof POINTS[number]

export interface Kept {
  /** The turns gone by, `0` to `40`, or `40c`, once compacted. */
  name: string
  /** The run's clock, in ms after the ring. */
  at: number
  /** The real path of the profile the session is in; null for a stand-in, which has none. */
  profile: string | null
  harness_sha: string | null
  /** What the session has used so far, where the stream said. */
  session_usage?: Usage
  /** The turn's own row: a process may stop between the copy and the row. */
  row: object
  st: Staged
}

/** Every name a copy may have, in the order the turns go. */
const NAMES = [...Array.from({ length: LONG_TURNS + 1 }, (_, n) => `${n}`), '40c']
const PART = '.part'

const COPY: CopySyncOptions = {
  recursive: true,
  // As git keeps them: a relative link stays one.
  verbatimSymlinks: true,
  preserveTimestamps: true,
  // A pipe or a socket the agent's program left cannot be copied.
  filter: (path) => {
    const is = lstatSync(path)
    return is.isFile() || is.isDirectory() || is.isSymbolicLink()
  },
}

/** One case's copies, in `dir`: `<flow>/<variant>/.kept/<case id>`. */
export class Copies {
  readonly #dir: string
  readonly #sha: string | null

  /** `harnessSha`: the pass's. It goes into each copy, and a copy of another is refused. */
  constructor(dir: string, harnessSha: string | null) {
    this.#dir = dir
    this.#sha = harnessSha
  }

  /** The furthest copy, or null. */
  last(): Kept | null {
    const name = this.#whole().at(-1)
    return name === undefined ? null : this.#read(name)
  }

  has(name: string): boolean {
    return this.#whole().includes(name)
  }

  /** Copies the run and its session; the copy before it goes unless it is a point. */
  keep(st: Staged, kept: Omit<Kept, 'st' | 'profile' | 'harness_sha'>): void {
    const { name } = kept
    const before = this.#whole()
    // A name that is none has the place -1, so it follows nothing either.
    if (NAMES.indexOf(name) <= NAMES.indexOf(before.at(-1) ?? '')) throw new Error(`a copy ${JSON.stringify(name)} may not follow ${before.at(-1) ?? 'none'}`)
    const full: Kept = { ...kept, harness_sha: this.#sha, profile: profileOf(st.env.CLAUDE_CONFIG_DIR), st }
    this.#check(full, name)
    this.#sweep()
    const part = join(this.#dir, `${name}${PART}`)
    cpSync(st.root, join(part, 'root'), COPY)
    if (full.profile !== null) copySession(st, full.profile, join(part, 'session'))
    writeFileSync(join(part, 'kept.json'), JSON.stringify(full))
    renameSync(part, join(this.#dir, name))
    for (const old of before) if (!(POINTS as readonly string[]).includes(old)) this.#remove(old)
  }

  /** The run as that copy has it, at the path it had, with nothing of a later one. An ending's own session is not the
   *  copy's: unstage removes it with the ending's run. */
  putBack(name: string): Staged {
    if (!this.has(name)) throw new Error(`there is no copy ${JSON.stringify(name)}`)
    const { st, profile } = this.#read(name)
    // Before its folder is there, so an exit after a copy that failed removes what there is of it.
    track(st)
    rmSync(st.root, { recursive: true, force: true })
    endSession(st)
    cpSync(join(this.#dir, name, 'root'), st.root, COPY)
    if (profile !== null) copySession(st, join(this.#dir, name, 'session'), profile)
    return st
  }

  /** Removes every copy of the case, the first first: a process killed here leaves the furthest. */
  drop(): void {
    for (const name of this.#whole()) this.#remove(name)
    this.#sweep()
    // Empty by now, or it stays.
    if (existsSync(this.#dir)) rmdirSync(this.#dir)
  }

  /** What the case's folder holds: copies and parts of copies alone, or it is not ours to remove from. */
  #entries(): string[] {
    for (const folder of [dirname(this.#dir), this.#dir]) if (!noneOrFolder(folder)) throw new Error("the folder of a case's copies is a link or a file")
    if (!existsSync(this.#dir)) return []
    const names = readdirSync(this.#dir)
    const odd = names.find((name) => !NAMES.includes(name.endsWith(PART) ? name.slice(0, -PART.length) : name) || !noneOrFolder(join(this.#dir, name)))
    if (odd !== undefined) throw new Error(`the folder of a case's copies holds ${JSON.stringify(odd)}, which is no copy`)
    return names
  }

  /** The names of the whole copies, the furthest last. */
  #whole(): string[] {
    const names = this.#entries()
    return NAMES.filter((name) => names.includes(name))
  }

  #sweep(): void {
    for (const name of this.#entries()) if (name.endsWith(PART)) rmSync(join(this.#dir, name), { recursive: true, force: true })
  }

  /** Takes its name from a copy first: one half removed is no copy. */
  #remove(name: string): void {
    const part = join(this.#dir, `${name}${PART}`)
    renameSync(join(this.#dir, name), part)
    rmSync(part, { recursive: true, force: true })
  }

  #read(name: string): Kept {
    const kept = JSON.parse(readFileSync(join(this.#dir, name, 'kept.json'), 'utf8')) as Kept
    this.#check(kept, name)
    if (!lstatSync(join(this.#dir, name, 'root'), { throwIfNoEntry: false })?.isDirectory()) throw new Error(`the copy ${name} is not whole: it has no run folder`)
    return kept
  }

  /** Throws unless the copy is of a run of this pass and each path it names is that run's own. */
  #check({ name: named, profile, harness_sha, st }: Kept, name: string): void {
    const refused = (why: string) => new Error(`the copy ${name} is refused: ${why}`)
    const id = basename(st.root)
    const work = join(realpathSync(tmpdir()), RUN_FOLDER)
    const root = join(work, id)
    // By its exact text, as stage() wrote it: no other spelling of a path is looked into.
    if (!UUID.test(id) || st.root !== root || !noneOrFolder(work) || !noneOrFolder(root)) throw refused("its run folder is not a run's in this Mac's temp folder")
    const origin = join(root, 'origin.git')
    if (named !== name || st.repo !== join(root, 'repo') || st.recFile !== join(root, RECORD_FOLDER, 'calls.jsonl') || (st.origin ?? origin) !== origin ||
      st.env.TMPDIR !== join(root, 'tmp')) throw refused("it names another path than its run folder's, or another copy")
    if (profile !== profileOf(st.env.CLAUDE_CONFIG_DIR) || (profile !== null && profile !== profileOf(process.env.CLAUDE_CONFIG_DIR))) throw refused('it was made under another profile folder')
    if (harness_sha !== this.#sha) throw refused('it is of another harness sha')
    // Throws on a session whose id would name what is not its own.
    sessionPaths(st)
  }
}

/** Nothing there, or a folder: no link, which would lead a removal or a copy elsewhere. */
function noneOrFolder(path: string): boolean {
  return lstatSync(path, { throwIfNoEntry: false })?.isDirectory() ?? true
}

/** The real path of the profile folder a CLAUDE_CONFIG_DIR names, or null where none is named. */
function profileOf(dir: string | undefined): string | null {
  if (!dir) return null
  if (!existsSync(dir)) throw new Error('the profile folder is not there')
  return realpathSync(dir)
}

/** Copies the run's session, by the paths endSession removes and no other, from a folder laid out as a profile to another. */
function copySession(st: Staged, from: string, to: string): void {
  for (const path of sessionPaths({ ...st, env: { CLAUDE_CONFIG_DIR: from } })) {
    if (lstatSync(join(from, path), { throwIfNoEntry: false })) cpSync(join(from, path), join(to, path), COPY)
  }
}
