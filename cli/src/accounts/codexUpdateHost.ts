/**
 * What the update behind Skip (codexUpdate.ts) uses of this computer: the Codex program agents here launch, its own
 * `--version`, the installer run with no shell and its input closed in a process group of its own, a process's start
 * time from `ps`, the swap's renames, the hold a Desktop download puts on launches, and the component's record in the
 * data folder.
 *
 * The hold is the download's own marker (engines/kit/downloadMarker.ts), which the launch path already waits on: a
 * small process whose command line names the download, its pid in `~/.harness/run/downloading-codex` while the swap
 * runs, both gone after it. A marker a live download holds is never written over.
 */
import { execFile, spawn } from 'node:child_process'
import { access, constants, mkdir, realpath, rename, rm, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { harnessPath } from '../config/harnessHome.js'
import { accountHome } from '../lib/accountHome.js'
import { DOWNLOAD_NAME, engineDownloading } from '../engines/kit/downloadMarker.js'
import { withNodeForScript } from '../engines/kit/launchExecutable.js'
import { managedNodePath } from '../lib/nodeRuntime.js'
import { engineBin, executableFileIdentity } from '../lib/engineBin.js'
import { resolveBinaryOnPath } from '../lib/binaryOnPath.js'
import { psEnv } from '../lib/childLocale.js'
import { lstartMs } from '../lib/lstart.js'
import { startEngine } from '../lib/engineProcess.js'
import { atomicWriteFileAsync, readState } from '../lib/secureState.js'
import { ASIDE, STAGING, type UpdateDeps, type UpdateEntry } from './codexUpdate.js'
import { linesFrom } from './files.js'

export const UPDATES_FILE = 'codex-updates.json'
/** How long `--version` and `ps` may take. */
export const ASK_MS = 10_000
/** After its time, the installer's group is asked to end, then ended. */
const END_GRACE_MS = 5_000
/** The hold's process ends by itself after this, should this process die in the swap. */
const HOLD_MS = 60_000
/** How long the hold may take to be one a launch reads. */
const HOLD_READY_MS = 2_000

const answerOf = (file: string, args: readonly string[], env: NodeJS.ProcessEnv): Promise<string | null> => new Promise((resolve) => {
  execFile(file, args, { env, timeout: ASK_MS, maxBuffer: 64 * 1024 }, (error, stdout) => { resolve(error ? null : stdout.trim() || null) })
})

/** As `kill -0`: a process of another user (EPERM) is there too. */
const alive = (pid: number): boolean => {
  try { process.kill(pid, 0); return true } catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM' }
}

/** The first line of [file], read in pieces (files.ts); null where there is none. A marker that can't be read is never
 *  taken for ours. */
async function firstLine(file: string): Promise<string | null> {
  try { for await (const line of linesFrom(file, 0)) return line } catch { /* none */ }
  return null
}

/** A process's start as `ps` prints it, in the C form and UTC: the same text whatever language or time zone this Harness
 *  was started under, so that a restart knows its installer again. Null: no process has [pid] (ps answers 1, with
 *  nothing); undefined: ps gave no answer it can read. */
const startOf = (pid: number): Promise<string | null | undefined> => new Promise((resolve) => {
  execFile('ps', ['-o', 'lstart=', '-p', String(pid)], { env: { ...psEnv(), TZ: 'UTC' }, timeout: ASK_MS, maxBuffer: 64 * 1024 }, (error, stdout) => {
    const text = stdout.trim()
    if (error) resolve((error as { code?: unknown }).code === 1 && !text ? null : undefined)
    else resolve(lstartMs(text) === undefined ? undefined : text)
  })
})

const isEntry = (value: unknown): value is UpdateEntry => {
  const each = value as Partial<UpdateEntry> | null
  return !!each && typeof each.key === 'string' && typeof each.version === 'string' && typeof each.path === 'string' && typeof each.real === 'string'
    && (each.state === 'running' || each.state === 'failed') && typeof each.at === 'number'
}

/** [env]: the environment agents here launch with, whose PATH finds their Codex. */
export function codexUpdateHost({ dataDir, env, log = (line) => { console.log(line) }, now = Date.now, platform = process.platform, home = accountHome() }: {
  dataDir: string
  home?: string
  env(): Promise<NodeJS.ProcessEnv>
  /** The daemon's log. */
  log?: (line: string) => void
  now?: () => number
  platform?: NodeJS.Platform
}): UpdateDeps {
  const file = join(dataDir, UPDATES_FILE)
  const can = (path: string, mode: number): Promise<boolean> => access(path, mode).then(() => true, () => false)
  return {
    platform, log, now,
    async program() {
      const path = resolveBinaryOnPath(engineBin('codex', platform), await env())
      const identity = path === null ? null : executableFileIdentity(path)
      return identity && { path: identity.path, real: identity.realPath, key: identity.realPath }
    },
    // With the environment a launch gives it: Harness's Node at the end of the PATH for a Node script where no folder
    // has one. Asked otherwise, a Codex Harness put in ~/.local would answer nothing, and one agents can't start pass.
    version: async (path) => answerOf(path, ['--version'], withNodeForScript(path, await env())),
    // The Node Harness runs and installs its npm engines with, and the npm its install keeps beside it.
    async runtime() {
      const node = await realpath(managedNodePath()).catch(() => null)
      return node ? { node, cli: join(dirname(node), '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js') } : null
    },
    writable: (folder) => can(folder, constants.W_OK),
    exists: (path) => can(path, constants.F_OK),
    async run(command, args, extra, ms, started) {
      const engine = startEngine({ file: command, args, env: { ...await env(), ...extra }, platform, stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' })
      const pid = engine.pid
      if (pid === null) return 'failed'
      let late = false
      const end = (signal: NodeJS.Signals): void => { try { process.kill(-pid, signal) } catch { /* gone */ } }
      // The bound first: nothing after it, such as a record that can't be written, leaves npm with none.
      const timer = setTimeout(() => {
        late = true
        end('SIGTERM')
        setTimeout(() => { end('SIGKILL') }, END_GRACE_MS).unref()
      }, ms)
      timer.unref()
      const stop = async (): Promise<void> => {
        clearTimeout(timer)
        end('SIGKILL')
        await engine.ended
      }
      // Known by its start, or not run: a restart could not tell it from another process at its pid. One gone (null,
      // and no process has its pid) is over, and its own code says how: nothing of it is left for a restart to wait for.
      const since = await startOf(pid)
      if (since === undefined || since === null && alive(pid)) {
        await stop()
        return 'failed'
      }
      // Not left to run unrecorded: a restart would neither wait for it nor end it.
      if (since !== null) try { await started(pid, since) } catch (error) {
        await stop()
        throw error
      }
      const code = await engine.ended
      clearTimeout(timer)
      // Nothing of a group past its time is left to write beside what runs next, such as a put-back.
      if (late) end('SIGKILL')
      return late ? 'timeout' : code === 0 ? 'done' : 'failed'
    },
    started: startOf,
    async end(pid) { try { process.kill(-pid, 'SIGKILL') } catch { /* gone */ } },
    move: (from, to) => rename(from, to),
    async remove(path) {
      // Only the installer's own two folders, and the package npm staged in the first: never anything else by mistake,
      // the person's own @openai/codex least of all.
      const name = basename(path), parent = basename(dirname(path))
      const staging = resolve(path, '..', '..', '..', '..')
      const staged = basename(staging) === STAGING && resolve(path) === join(staging, 'lib', 'node_modules', '@openai', 'codex')
      if (!(name === STAGING && parent === 'node_modules' || name === ASIDE && parent === '@openai' || staged)) {
        throw Object.assign(new Error('not the installer\'s'), { code: 'NOT_OURS' })
      }
      await rm(path, { recursive: true, force: true })
    },
    async hold() {
      if (await engineDownloading('codex', home)) return null
      const folder = harnessPath('run', home), marker = join(folder, 'downloading-codex')
      const holder = spawn(process.execPath, ['-e', `setTimeout(() => {}, ${HOLD_MS})`, DOWNLOAD_NAME], { stdio: 'ignore', windowsHide: true })
      // One that can't start (out of processes or files) is told by this event, later: unheard, it ends the service.
      holder.on('error', () => {})
      const pid = holder.pid
      const release = async (): Promise<void> => {
        if (pid !== undefined && (await firstLine(marker))?.trim() === String(pid)) await unlink(marker).catch(() => {})
        holder.kill('SIGKILL')
      }
      if (pid === undefined) return null
      try {
        await mkdir(folder, { recursive: true, mode: 0o700 })
        await writeFile(marker, String(pid))
      } catch (error) {
        holder.kill('SIGKILL')
        throw error
      }
      // As a launch reads it: the holder's command line is its own once it runs.
      for (const until = Date.now() + HOLD_READY_MS; !await engineDownloading('codex', home);) {
        if (Date.now() > until) { await release(); return null }
        await new Promise((resolve) => { setTimeout(resolve, 20) })
      }
      return release
    },
    async read() {
      const read = readState(file, 'cache', (text) => {
        const value: unknown = JSON.parse(text)
        if (!Array.isArray(value)) throw new Error('not a list')
        return value.filter(isEntry)
      })
      return read.state === 'ok' ? read.value : []
    },
    async write(entries) {
      await atomicWriteFileAsync(file, `${JSON.stringify(entries)}\n`, 'cache')
    },
  }
}
