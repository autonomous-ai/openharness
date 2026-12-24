/**
 * Codex updated behind Skip (#6109, part 2): once Skip has taken Codex's own update screen away, the program that agent
 * runs is updated, so that the next launch is on the new version. Nobody waits for it: every agent at the screen has
 * gone on by Skip already. Only after a screen Codex itself showed, so never for a person who chose "Skip until next
 * version" or turned its check off. Not on Windows, where the agents at the screen run the very program an installer
 * would replace.
 *
 * The installer is ours, never the screen's: npm, for a program that is an npm global install, with fixed arguments,
 * no shell, its input closed and INSTALL_MS at most, then ended with its process group. Anything else is left at Skip.
 * Homebrew too: it rolls back an upgrade that failed but not one a signal ended, and by then it has taken the old
 * Codex away (Library/Homebrew/cask/upgrade.rb start_upgrade, `rescue => e`), so one ended at its time leaves none. "Worked" is a version newer than before, as the program answers it,
 * also asked after a failed or timed-out run. Harness started it, so a Codex that no longer answers is its to mend: npm
 * installs the version it had, once, by the same command and bounds. Past that, a new agent is refused with "Codex is
 * installed but cannot run" (engines/nativeLaunch.ts ENGINE_CANNOT_RUN), as it comes when the person needs Codex.
 *
 * One installer at a time, and one try for each program (by its real path) and the version it had. The record
 * (codex-updates.json, this component's own) keeps a running installer, by its process and that process's start time,
 * so that a Harness restart neither starts a second one beside it nor forgets it; and each failed try. A good one is
 * dropped. At most UPDATES_MAX entries, the oldest first; a damaged file reads as none.
 */
import { join, sep } from 'node:path'
import { errorKind } from '../lib/log.js'

export const INSTALL_MS = 5 * 60_000
export const UPDATES_MAX = 64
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

export type Installer = {
  kind: 'npm'
  command: string
  /** Its arguments to install [spec], such as `latest`. */
  args(spec: string): string[]
  env: Record<string, string>
  /** What must be there for it to run. */
  needs: readonly string[]
  folders: readonly string[]
}

export interface UpdateDeps {
  platform: NodeJS.Platform
  /** The Codex program agents here launch, as a file. Null: none. */
  program(): Promise<Program | null>
  /** `codex --version`, bounded. Null: no answer. */
  version(path: string): Promise<string | null>
  writable(folder: string): Promise<boolean>
  /** Whether [path] is there. */
  exists(path: string): Promise<boolean>
  /** Runs it with no shell, its input closed, in a process group of its own ended at [ms]. [started] with its process. */
  run(command: string, args: readonly string[], env: Record<string, string>, ms: number,
    started: (pid: number, pidStart: string) => Promise<void>): Promise<'done' | 'failed' | 'timeout'>
  /** The start time of the process [pid], or null when none runs. */
  started(pid: number): Promise<string | null>
  /** Ends the process group [pid] leads. */
  end(pid: number): Promise<void>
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
export function installerOf(real: string, platform: NodeJS.Platform): Installer | null {
  if (platform === 'win32') return null
  const parts = real.split(sep)
  const modules = parts.findIndex((part, at) => part === 'node_modules' && parts[at - 1] === 'lib' && parts[at + 1] === '@openai' && parts[at + 2] === 'codex')
  if (modules > 1) {
    const prefix = parts.slice(0, modules - 1).join(sep)
    // npm by the node beside it, never by its own `#!/usr/bin/env node`, and into this prefix, whatever ~/.npmrc says:
    // another node first on the PATH, or a prefix of the person's, would install a second Codex elsewhere.
    const cli = join(prefix, 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'), node = join(prefix, 'bin', 'node')
    return { kind: 'npm', command: node, args: (spec) => [cli, 'install', '-g', `@openai/codex@${spec}`], env: { npm_config_prefix: prefix },
      needs: [node, cli], folders: [join(prefix, 'lib', 'node_modules'), join(prefix, 'bin')] }
  }
  return null
}

export interface CodexUpdate {
  /** Skip took an update screen away here. */
  skipped(): Promise<void>
  /** At this service's start: an installer the last one left. */
  resumed(everyMs?: number): Promise<void>
}

export function createCodexUpdate(deps: UpdateDeps): CodexUpdate {
  const { log } = deps
  let busy = false

  const entries = async (): Promise<UpdateEntry[]> => {
    try { return await deps.read() } catch (error) {
      log(`[codex-update] record not read · ${errorKind(error)}`)
      return []
    }
  }

  async function keep(change: (now: UpdateEntry[]) => UpdateEntry[]): Promise<void> {
    await deps.write(change(await entries()).slice(-UPDATES_MAX))
  }

  /** What became of the update of [entry]'s program, by its version now; one that no longer answers is put back. */
  async function ended(entry: Pick<UpdateEntry, 'key' | 'version' | 'path' | 'real'>, by: string, how: string): Promise<void> {
    const after = versionOf(await deps.version(entry.path))
    const worked = after !== null && newer(after, entry.version)
    log(`[codex-update] update · ${by} · ${entry.version} → ${after ?? 'none'} · ${worked ? 'worked' : `failed · ${how}`}`)
    const { key, version, path, real } = entry
    await keep((now) => [...now.filter((each) => each.key !== key || each.version !== version),
      ...worked ? [] : [{ key, version, path, real, state: 'failed' as const, at: deps.now() }]])
    if (after === null) await putBack(entry)
  }

  /** npm installs the version [entry]'s program had, once. */
  async function putBack({ version, path, real }: Pick<UpdateEntry, 'version' | 'path' | 'real'>): Promise<void> {
    const installer = installerOf(real, deps.platform)
    if (!installer) return
    await deps.run(installer.command, installer.args(version), installer.env, INSTALL_MS, async () => {})
    log(`[codex-update] put back · npm · ${version} · ${versionOf(await deps.version(path)) === version ? 'worked' : 'failed'}`)
  }

  async function update(): Promise<void> {
    if (deps.platform === 'win32') return
    const program = await deps.program()
    if (!program) return
    const installer = installerOf(program.real, deps.platform)
    if (!installer || !(await Promise.all(installer.needs.map((path) => deps.exists(path)))).every(Boolean)) return
    const version = versionOf(await deps.version(program.path))
    if (!version) return
    const { key, path, real } = program
    if ((await entries()).some((each) => each.key === key && each.version === version || each.state === 'running')) return
    if (!(await Promise.all(installer.folders.map((folder) => deps.writable(folder)))).every(Boolean)) {
      log(`[codex-update] update · ${installer.kind} · ${version} · not run · not writable`)
      await keep((now) => [...now, { key, version, path, real, state: 'failed', at: deps.now() }])
      return
    }
    const at = deps.now()
    const how = await deps.run(installer.command, installer.args('latest'), installer.env, INSTALL_MS, async (pid, pidStart) => {
      await keep((now) => [...now, { key, version, path, real, state: 'running', at, pid, pidStart }])
    })
    await ended({ key, version, path, real }, installer.kind, how)
  }

  return {
    async skipped() {
      if (busy) return
      busy = true
      try { await update() } catch (error) { log(`[codex-update] update · not run · ${errorKind(error)}`) } finally { busy = false }
    },
    async resumed(everyMs = RESUMED_EVERY_MS) {
      const left = (await entries()).filter(({ state }) => state === 'running')
      if (!left.length) return
      busy = true
      try {
        for (const entry of left) {
          const runs = async (): Promise<boolean> => entry.pid !== undefined && await deps.started(entry.pid) === entry.pidStart
          while (await runs() && deps.now() < entry.at + INSTALL_MS) await new Promise((resolve) => { setTimeout(resolve, everyMs).unref?.() })
          // Past its time: the timer that would have ended it went with the process that started it.
          const late = await runs()
          if (late) await deps.end(entry.pid!)
          await ended(entry, 'resumed', late ? 'timeout' : 'restarted')
        }
      } catch (error) { log(`[codex-update] update · not resumed · ${errorKind(error)}`) } finally { busy = false }
    },
  }
}
