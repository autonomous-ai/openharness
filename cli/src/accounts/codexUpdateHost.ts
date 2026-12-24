/**
 * What the update behind Skip (codexUpdate.ts) uses of this computer: the Codex program agents here launch, its own
 * `--version`, the installer run with no shell and its input closed in a process group of its own, a process's start
 * time from `ps`, and the component's record in the data folder.
 */
import { execFile } from 'node:child_process'
import { access, constants } from 'node:fs/promises'
import { join } from 'node:path'
import { engineBin, executableFileIdentity } from '../lib/engineBin.js'
import { resolveBinaryOnPath } from '../lib/binaryOnPath.js'
import { startEngine } from '../lib/engineProcess.js'
import { atomicWriteFileAsync, readState } from '../lib/secureState.js'
import type { UpdateDeps, UpdateEntry } from './codexUpdate.js'

export const UPDATES_FILE = 'codex-updates.json'
/** How long `--version` and `ps` may take. */
export const ASK_MS = 10_000
/** After its time, the installer's group is asked to end, then ended. */
const END_GRACE_MS = 5_000

const answerOf = (file: string, args: readonly string[], env: NodeJS.ProcessEnv): Promise<string | null> => new Promise((resolve) => {
  execFile(file, args, { env, timeout: ASK_MS, maxBuffer: 64 * 1024 }, (error, stdout) => { resolve(error ? null : stdout.trim() || null) })
})

const isEntry = (value: unknown): value is UpdateEntry => {
  const each = value as Partial<UpdateEntry> | null
  return !!each && typeof each.key === 'string' && typeof each.version === 'string' && typeof each.path === 'string' && typeof each.real === 'string'
    && (each.state === 'running' || each.state === 'failed') && typeof each.at === 'number'
}

/** [env]: the environment agents here launch with, whose PATH finds their Codex. */
export function codexUpdateHost({ dataDir, env, log = (line) => { console.log(line) }, now = Date.now, platform = process.platform }: {
  dataDir: string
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
    version: async (path) => answerOf(path, ['--version'], await env()),
    writable: (folder) => can(folder, constants.W_OK),
    exists: (path) => can(path, constants.F_OK),
    async run(command, args, extra, ms, started) {
      const engine = startEngine({ file: command, args, env: { ...await env(), ...extra }, platform, stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' })
      const pid = engine.pid
      if (pid === null) return 'failed'
      const since = await answerOf('ps', ['-o', 'lstart=', '-p', String(pid)], process.env)
      await started(pid, since ?? '')
      let late = false
      const end = (signal: NodeJS.Signals): void => { try { process.kill(-pid, signal) } catch { /* gone */ } }
      const timer = setTimeout(() => {
        late = true
        end('SIGTERM')
        setTimeout(() => { end('SIGKILL') }, END_GRACE_MS).unref()
      }, ms)
      timer.unref()
      const code = await engine.ended
      clearTimeout(timer)
      // Nothing of a group past its time is left to write beside what runs next, such as a put-back.
      if (late) end('SIGKILL')
      return late ? 'timeout' : code === 0 ? 'done' : 'failed'
    },
    started: (pid) => answerOf('ps', ['-o', 'lstart=', '-p', String(pid)], process.env),
    async end(pid) { try { process.kill(-pid, 'SIGKILL') } catch { /* gone */ } },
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
