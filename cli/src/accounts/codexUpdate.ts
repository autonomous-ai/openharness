/**
 * Codex updated behind Skip (#6109, part 2): once Skip has taken Codex's own update screen away, the program that agent
 * runs is updated, so that the next launch is on the new version. Nobody waits for it: every agent at the screen has
 * gone on by Skip already. Only after a screen Codex itself showed, so never for a person who chose "Skip until next
 * version" or turned its check off. Not on Windows, where the agents at the screen run the very program an installer
 * would replace.
 *
 * The installer is ours, never the screen's: npm, for a program that is an npm global install, by the node and npm beside
 * it, or, with neither pair there (the Codex Harness itself puts in ~/.local), by Harness's own pair; with fixed arguments,
 * no shell, its input closed and INSTALL_MS at most, then ended with its process group. Anything else is left at Skip.
 * Homebrew too: it rolls back an upgrade that failed but not one a signal ended, and by then it has taken the old
 * Codex away (Library/Homebrew/cask/upgrade.rb start_upgrade, `rescue => e`), so one ended at its time leaves none.
 *
 * npm installs into a staging folder of ours beside the package (STAGING), never in place: `npm install -g` takes the
 * old package away as it starts, and a launch meanwhile found no Codex and had Harness's own installer put a second one
 * in ~/.local (a real run, 2026-12-24). The staged program's version is asked there; only one newer than before is
 * swapped in, by two renames, the old package set aside (ASIDE) until the new one answers by the program's own path,
 * else swapped back. The swap's gap is held by the marker a launch already waits on for a Desktop download
 * (engines/kit/downloadMarker.ts), so a launch in it is held and tried again. The bin link is never touched: it names
 * the package's folder. Each start clears what a kill left, by those two exact names alone: a set-aside package with
 * none in its place goes back; one beside a new package that answers goes. Harness started this, so it never leaves the
 * person with less than they had; a Codex broken some other way is refused with "Codex is installed but cannot run"
 * (engines/nativeLaunch.ts ENGINE_CANNOT_RUN).
 *
 * One installer at a time. After a failed try Harness tries the same program (by its real path) again a day later at the
 * earliest, whatever version the program has by then, so one failed download doesn't leave it on Skip for good. The record (codex-updates.json, this component's own) keeps a running installer, by its process and that
 * process's start time, so that a Harness restart neither starts a second one beside it nor forgets it: it is ended once
 * past its time, and the next Skip tries again; and each failed try, with when. A good one is dropped. At most
 * UPDATES_MAX entries, the oldest first; a damaged file reads as none.
 */
import { join, relative, sep } from 'node:path'
import { errorKind } from '../lib/log.js'

export const INSTALL_MS = 5 * 60_000
export const UPDATES_MAX = 64
/** How long a failed try holds the next back. A try that is further off than this either way, a clock set back or forward,
 *  holds nothing. */
export const TRY_AGAIN_MS = 24 * 60 * 60_000
/** How often an installer a restart found running is looked at: it is no child of this process, so nothing tells. */
export const RESUMED_EVERY_MS = 5_000

export interface UpdateEntry {
  /** The program, by its real path: an install writes a new file there, and it is the same program. */
  key: string
  /** The version it had before. */
  version: string
  path: string
  /** Its real path, by which its installer is known again after a restart. */
  real: string
  state: 'running' | 'failed'
  at: number
  pid?: number
  /** The OS's start time of that process: a pid reused by another process has another. */
  pidStart?: string
}

export interface Program { path: string; real: string; key: string }

/** Ours, beside the package, by these exact names alone: npm passes dot folders by, and so does a person's `npm ls`. */
export const STAGING = '.harness-codex-update'
export const ASIDE = '.harness-codex-before-update'

export type Installer = {
  kind: 'npm'
  command: string
  /** Its arguments to install [spec], such as `latest`, into the staging folder. */
  args(spec: string): string[]
  env: Record<string, string>
  /** What must be there for it to run. */
  needs: readonly string[]
  /** Where the swap renames. */
  folders: readonly string[]
  /** The package's folder, which the bin link names. */
  target: string
  staging: string
  /** The package npm put in the staging folder, and its program there. */
  staged: string
  stagedProgram: string
  aside: string
}

export interface UpdateDeps {
  platform: NodeJS.Platform
  /** The Codex program agents here launch, as a file. Null: none. */
  program(): Promise<Program | null>
  /** Harness's own Node and its npm, as a pair, for a Codex with none beside it (Harness puts one in ~/.local so). Null:
   *  none to tell. */
  runtime(): Promise<{ node: string; cli: string } | null>
  /** `codex --version`, bounded, run as agents here launch it. Null: no answer. */
  version(path: string): Promise<string | null>
  writable(folder: string): Promise<boolean>
  /** Whether [path] is there. */
  exists(path: string): Promise<boolean>
  /** Runs it with no shell, its input closed, in a process group of its own ended at [ms]. [started] with its process. */
  run(command: string, args: readonly string[], env: Record<string, string>, ms: number,
    started: (pid: number, pidStart: string) => Promise<void>): Promise<'done' | 'failed' | 'timeout'>
  /** The start time of the process [pid]; null when none runs, undefined when it can't be told. */
  started(pid: number): Promise<string | null | undefined>
  /** Ends the process group [pid] leads. */
  end(pid: number): Promise<void>
  /** A rename, which fails where [to] is there. */
  move(from: string, to: string): Promise<void>
  /** Deletes [path], one of the installer's own two folders, with what is in it. */
  remove(path: string): Promise<void>
  /** Holds new Codex launches as a download does, until the release it answers; null: a download holds them already. */
  hold(): Promise<(() => Promise<void>) | null>
  read(): Promise<UpdateEntry[]>
  write(entries: readonly UpdateEntry[]): Promise<void>
  log(line: string): void
  now(): number
}

const SEMVER = /(\d+)\.(\d+)\.(\d+)/

const versionOf = (answer: string | null): string | null => answer?.match(SEMVER)?.[0] ?? null

const newer = (after: string, before: string): boolean => {
  const [a, b] = [after, before].map((each) => each.split('.').map(Number))
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i]
  return false
}

/** The installer of the program at [real], by where it lives alone. Null: none Harness runs. */
export function installerOf(real: string, platform: NodeJS.Platform, runtime?: { node: string; cli: string }): Installer | null {
  if (platform === 'win32') return null
  const parts = real.split(sep)
  const modules = parts.findIndex((part, at) => part === 'node_modules' && parts[at - 1] === 'lib' && parts[at + 1] === '@openai' && parts[at + 2] === 'codex')
  if (modules < 2) return null
  const prefix = parts.slice(0, modules - 1).join(sep), nodeModules = join(prefix, 'lib', 'node_modules')
  const scope = join(nodeModules, '@openai'), target = join(scope, 'codex'), staging = join(nodeModules, STAGING)
  const staged = join(staging, 'lib', 'node_modules', '@openai', 'codex')
  // npm by the node beside it, never by its own `#!/usr/bin/env node`, and into our staging folder by an argument, which
  // wins over ~/.npmrc and the person's npm_config_prefix or NPM_CONFIG_PREFIX (npm reads either case, the last one
  // set winning): another node first on the PATH, or a prefix of the person's, would install a second Codex elsewhere.
  // [runtime]: both of Harness's own instead, for a prefix with no node and npm of its own; never one of each.
  const cli = runtime?.cli ?? join(nodeModules, 'npm', 'bin', 'npm-cli.js'), node = runtime?.node ?? join(prefix, 'bin', 'node')
  return { kind: 'npm', command: node, args: (spec) => [cli, 'install', '-g', `--prefix=${staging}`, `@openai/codex@${spec}`],
    env: { npm_config_fund: 'false', npm_config_audit: 'false', npm_config_update_notifier: 'false' },
    needs: [node, cli, target], folders: [nodeModules, scope], target, staging, staged,
    stagedProgram: join(staged, relative(target, real)), aside: join(scope, ASIDE) }
}

export interface CodexUpdate {
  /** Skip took an update screen away here. */
  skipped(): Promise<void>
  /** At this service's start: an installer the last one left, and what a kill left of a swap. */
  resumed(everyMs?: number): Promise<void>
}

export function createCodexUpdate(deps: UpdateDeps): CodexUpdate {
  const { log } = deps
  let busy = false
  /** Each program and why it was left out, said once a start. */
  const told = new Set<string>()
  const leftOut = (key: string, why: string): void => {
    if (told.has(`${key}\n${why}`)) return
    told.add(`${key}\n${why}`)
    log(`[codex-update] update · left out · ${why}`)
  }
  const all = async (paths: readonly string[]): Promise<boolean> => (await Promise.all(paths.map((path) => deps.exists(path)))).every(Boolean)

  const entries = async (): Promise<UpdateEntry[]> => {
    try { return await deps.read() } catch (error) {
      log(`[codex-update] record not read · ${errorKind(error)}`)
      return []
    }
  }

  async function keep(change: (now: UpdateEntry[]) => UpdateEntry[]): Promise<void> {
    await deps.write(change(await entries()).slice(-UPDATES_MAX))
  }

  const without = ({ key, version }: Pick<UpdateEntry, 'key' | 'version'>) => (now: UpdateEntry[]) =>
    now.filter((each) => each.key !== key || each.version !== version)
  const failed = (entry: Pick<UpdateEntry, 'key' | 'version' | 'path' | 'real'>) => (now: UpdateEntry[]) =>
    [...without(entry)(now), { key: entry.key, version: entry.version, path: entry.path, real: entry.real, state: 'failed' as const, at: deps.now() }]

  /** The staged package in the old one's place, the old one aside until the new one answers newer by [path], else back.
   *  `held`: a download holds launches, and nothing moved. */
  async function swap(installer: Installer, path: string, before: string): Promise<{ how: 'worked' | 'swapped back' | 'held' | 'changed'; after: string | null }> {
    const release = await deps.hold()
    if (!release) return { how: 'held', after: null }
    try {
      // The person may have installed one of their own meanwhile: npm may still write it, and it is theirs to keep.
      if (versionOf(await deps.version(path)) !== before) return { how: 'changed', after: null }
      await deps.move(installer.target, installer.aside)
      try { await deps.move(installer.staged, installer.target) } catch (error) {
        await deps.move(installer.aside, installer.target)
        throw error
      }
      const after = versionOf(await deps.version(path))
      if (after !== null && newer(after, before)) {
        await deps.remove(installer.aside)
        return { how: 'worked', after }
      }
      await putBack(installer, installer.staged)
      return { how: 'swapped back', after }
    } finally { await release() }
  }

  /** The package aside back in place of the one there, which is renamed [away] first and deleted after: a whole Codex is
   *  in place but for the two renames, and a delete that fails or is killed halfway leaves it so. */
  async function putBack(installer: Installer, away: string): Promise<void> {
    await deps.move(installer.target, away)
    await deps.move(installer.aside, installer.target)
    await deps.remove(away)
  }

  /** What a kill left: a package aside goes back where there is none, else goes once the one in place answers. [everyMs]:
   *  at a start, a hold that stands is looked at again until it is gone, an installer's time at most: the killed swap's
   *  own outlives it (codexUpdateHost.ts HOLD_MS), and Codex is not left out of its place until the next start. */
  async function settle(installer: Installer, path: string, everyMs?: number): Promise<boolean> {
    const left: string[] = []
    let settled = true
    const clear = async (): Promise<void> => {
      if (!await deps.exists(installer.staging)) return
      await deps.remove(installer.staging)
      left.push('staging removed')
    }
    try {
      if (await deps.exists(installer.aside)) {
        let release = await deps.hold()
        for (const until = deps.now() + INSTALL_MS; !release && everyMs !== undefined && deps.now() < until;) {
          await new Promise((resolve) => { setTimeout(resolve, everyMs).unref?.() })
          release = await deps.hold()
        }
        if (!release) {
          left.push('held · left for the next start')
          settled = false
        } else try {
          // Where none is in place the old one goes back before anything is deleted: a delete that fails or takes long
          // keeps no Codex away.
          if (!await deps.exists(installer.target)) {
            await deps.move(installer.aside, installer.target)
            left.push('put back')
          } else if (versionOf(await deps.version(path)) !== null) {
            await deps.remove(installer.aside)
            left.push('old one removed')
          } else {
            // One that doesn't answer is renamed out of the way into the staging folder's place, cleared for it.
            await clear()
            await putBack(installer, installer.staging)
            left.push('put back')
          }
        } finally { await release() }
      }
      await clear()
    } finally { if (left.length) log(`[codex-update] leftovers · ${left.join(' · ')}`) }
    return settled
  }

  async function update(): Promise<void> {
    if (deps.platform === 'win32') return
    const program = await deps.program()
    if (!program) return
    let installer = installerOf(program.real, deps.platform)
    if (!installer) { leftOut(program.key, 'not installed with npm'); return }
    if (!await all(installer.needs)) {
      const runtime = await deps.runtime()
      installer = runtime && installerOf(program.real, deps.platform, runtime)
      if (!installer || !await all(installer.needs)) { leftOut(program.key, 'no node and npm to run'); return }
    }
    const version = versionOf(await deps.version(program.path))
    if (!version) { leftOut(program.key, 'its version not read'); return }
    const { key, path, real } = program, entry = { key, version, path, real }
    const recent = (each: UpdateEntry) => each.key === key && each.state === 'failed' && Math.abs(deps.now() - each.at) < TRY_AGAIN_MS
    if ((await entries()).some((each) => each.state === 'running' || recent(each))) return
    if (!(await Promise.all(installer.folders.map((folder) => deps.writable(folder)))).every(Boolean)) {
      log(`[codex-update] update · ${installer.kind} · ${version} · not run · not writable`)
      await keep(failed(entry))
      return
    }
    // What a kill left is settled first; a hold that stands leaves it, and this update, for later.
    if (!await settle(installer, path)) return
    const at = deps.now()
    try {
      const how = await deps.run(installer.command, installer.args('latest'), installer.env, INSTALL_MS, async (pid, pidStart) => {
        await keep((now) => [...now, { ...entry, state: 'running', at, pid, pidStart }])
      })
      // Only an installer that ended well, and whose program answers newer: one ended at its time or failing may have
      // left a program that answers beside files it never wrote, and never takes the old one's place.
      const staged = how === 'done' ? versionOf(await deps.version(installer.stagedProgram)) : null
      const swapped = staged !== null && newer(staged, version) ? await swap(installer, path, version) : null
      const worked = swapped?.how === 'worked'
      log(`[codex-update] update · ${installer.kind} · ${version} → ${staged ?? 'none'} · ${worked ? 'worked' : `failed · ${swapped?.how ?? how}`}`)
      await keep(worked ? without(entry) : failed(entry))
    } catch (error) {
      // Not left running: every later Skip would wait on it until the next start.
      await keep(failed(entry))
      throw error
    } finally {
      if (await deps.exists(installer.staging)) await deps.remove(installer.staging)
    }
  }

  return {
    async skipped() {
      if (busy) return
      busy = true
      try { await update() } catch (error) { log(`[codex-update] update · not run · ${errorKind(error)}`) } finally { busy = false }
    },
    async resumed(everyMs = RESUMED_EVERY_MS) {
      busy = true
      const looked = new Set<string>()
      const settleBy = async ({ real, path }: Pick<Program, 'real' | 'path'>): Promise<boolean> => {
        const installer = installerOf(real, deps.platform)
        // Each package once a start: one a hold kept for an installer's time is not waited on again.
        if (!installer || looked.has(installer.target)) return true
        looked.add(installer.target)
        return settle(installer, path, everyMs)
      }
      try {
        for (const entry of (await entries()).filter(({ state }) => state === 'running')) {
          // A group of its own only: the record is the person's file, and 1 or a negative pid names others' processes.
          const pid = entry.pid !== undefined && Number.isInteger(entry.pid) && entry.pid > 1 ? entry.pid : undefined
          // Running while ps says so, or can't tell: one taken for ended would have its folder cleared under it.
          const start = async (): Promise<string | null | undefined> => pid === undefined ? null : deps.started(pid)
          let now = await start()
          while ((now === undefined || now === entry.pidStart) && deps.now() < entry.at + INSTALL_MS) {
            await new Promise((resolve) => { setTimeout(resolve, everyMs).unref?.() })
            now = await start()
          }
          // Not known as ours, nor as gone: never ended by a pid that may be another's now, and kept for the next start.
          if (now === undefined) {
            log(`[codex-update] update · resumed · ${entry.version} · not known`)
            // Nor is what it may still write cleared under it.
            const installer = installerOf(entry.real, deps.platform)
            if (installer) looked.add(installer.target)
            continue
          }
          // Past its time: the timer that would have ended it went with the process that started it.
          const late = now === entry.pidStart
          if (late) await deps.end(pid!)
          log(`[codex-update] update · resumed · ${entry.version} · stopped · ${late ? 'timeout' : 'restarted'}`)
          // Settled by the record's own program: killed between the renames, the bin link leads nowhere and the PATH finds
          // none, or another Codex. Kept until settled, for the next start; then the next Skip tries again.
          if (!await settleBy(entry)) continue
          await keep(without(entry))
        }
        // And by each failed one, whose swap back may have failed (UPDATES_MAX at most, each package once), and the
        // program the PATH finds now.
        for (const entry of await entries()) await settleBy(entry)
        const program = await deps.program()
        if (program) await settleBy(program)
      } catch (error) { log(`[codex-update] update · not resumed · ${errorKind(error)}`) } finally { busy = false }
    },
  }
}
