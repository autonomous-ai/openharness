/**
 * Builds the Pro sim, the Pro's firmware C for the host (devices/harness-pro/firmware/test/pro_sim.sh), for the dial
 * eval's tier A. The binary sits in a cache folder named by a hash of every file it compiles, so a build with the same
 * inputs compiles nothing (docs/plans/2026-12-07-pro-app-eval-design.md, "The Pro sim").
 */
import { execFile } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { accessSync, constants, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync,
  rmSync, statSync } from 'node:fs'
import { tmpdir, userInfo } from 'node:os'
import { delimiter, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

/** The built binary's path, as the eval command hands it to tier A's spec. */
export const PRO_SIM_BIN = 'PRO_SIM_BIN'
/** Why the sim did not build: every Pro run is then a coverage gap with this reason. */
export const PRO_SIM_GAP = 'PRO_SIM_GAP'
/** Another checkout's firmware folder to build, to grade a fix's firmware. */
export const PRO_SIM_FIRMWARE = 'PRO_SIM_FIRMWARE'

const CHECKOUT_FW = fileURLToPath(new URL('../../../../devices/harness-pro/firmware', import.meta.url))
// pro_sim.c, its script and its stubs are always this checkout's, whichever firmware they build.
const TEST = join(CHECKOUT_FW, 'test')
// This checkout's and this account's, where tools keep their caches: a shared /tmp lets another account plant a
// binary the eval runs, and vitest gives each run and worker a temp folder of its own, so a cache there never hits.
const CACHE = fileURLToPath(new URL('../../../node_modules/.cache/harness-pro-sim', import.meta.url))
/** How much of a failed compile's stderr the gap keeps. */
const DETAIL_CHARS = 2048
/** A cold build takes about 13 s; a probe (git, python3) well under a second. */
const COMPILE_MS = 300_000
const PROBE_MS = 30_000

export interface ProSimDeps {
  has(cmd: string): Promise<boolean>
  /** Killed once it runs timeoutMs: a hung compiler or probe must not hang the eval. */
  run(cmd: string, args: string[], timeoutMs: number): Promise<{ code: number; stdout: string; stderr: string }>
  platform: NodeJS.Platform
  /** The folder whose builds are trusted: created for this account alone, and refused if any other could write in it. */
  cache: string
  env: NodeJS.ProcessEnv
  /** The account's home, from its passwd entry: vitest's setup points HOME at a temp folder, so HOME cannot say. */
  home: string
}
export type ProSimFirmware = 'this checkout' | 'PRO_SIM_FIRMWARE'
export interface ProSimBuilt { bin: string; firmware: ProSimFirmware; commit: string | null }
/** detail: the end of a failed compile's stderr, home and temp paths redacted; reason stays a fixed string. */
export interface ProSimGap { reason: string; detail?: string; firmware: ProSimFirmware; commit: string | null }

/** The real deps on the module given: tier A's spec passes the actual node:child_process, as it mocks its own. */
export function proSimDeps(childProcess: Pick<typeof import('node:child_process'), 'execFile'>): ProSimDeps {
  return {
    has: async (cmd) => (process.env.PATH ?? '').split(delimiter).some((dir) => {
      if (!dir) return false
      try {
        accessSync(join(dir, cmd), constants.X_OK)
        return true
      } catch {
        return false
      }
    }),
    run: (cmd, args, timeoutMs) => new Promise((done) => {
      childProcess.execFile(cmd, args, { timeout: timeoutMs, killSignal: 'SIGKILL' }, (error, stdout, stderr) => {
        // A command that could not start has a string code (ENOENT), and one killed at its bound none: 127, as a shell
        // gives a missing command, so either is a failure.
        done({ code: error ? (typeof error.code === 'number' ? error.code : 127) : 0, stdout, stderr })
      })
    }),
    platform: process.platform,
    cache: CACHE,
    env: process.env,
    home: userInfo().homedir,
  }
}

/** Every file under root/dir, named `<label>/<dir>/<path>`; none when the folder is missing, so the compile says so. */
function tree(label: string, root: string, dir: string): Array<[string, string]> {
  const at = join(root, dir)
  if (!existsSync(at)) return []
  return (readdirSync(at, { recursive: true }) as string[]).map((rel) => join(at, rel))
    .filter((path) => statSync(path).isFile()).map((path) => [`${label}/${relative(root, path)}`, path])
}
function file(label: string, root: string, name: string): Array<[string, string]> {
  const path = join(root, name)
  return existsSync(path) ? [[`${label}/${name}`, path]] : []
}

/** The first 16 hex of a sha256 over each input's name and bytes, sorted by name. fonts/ whole: gen_fonts.py bakes the
 * fonts its own table names besides the one --font names. */
function inputsHash(fw: string, cjson: string): string {
  const inputs = [
    ...tree('fw', fw, 'main'), ...file('fw', fw, 'scripts/gen_fonts.py'), ...tree('fw', fw, 'fonts'),
    ...file('test', TEST, 'pro_sim.c'), ...file('test', TEST, 'pro_sim.sh'), ...tree('test', TEST, 'host_esp'),
    ...file('cjson', cjson, 'cJSON.c'), ...file('cjson', cjson, 'cJSON.h'),
  ].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  const hash = createHash('sha256')
  for (const [name, path] of inputs) {
    const bytes = readFileSync(path)
    // The length keeps one file's bytes from reading as the next one's name.
    hash.update(`${name}\0${bytes.length}\0`).update(bytes)
  }
  return hash.digest('hex').slice(0, 16)
}

/** Each path under the home or a temp folder as `<path>/<its last name>`: the folders above it can name the work, and
 *  the detail is shared. A path runs to a space or a colon, so the compiler's line and message after it stay. */
function redactPaths(text: string, home: string): string {
  const roots = [home, tmpdir(), realpathSync(tmpdir())]
    // A root of "/" would swallow every path; longest first, so /private/var/… wins over /var/….
    .filter((root) => root.length > 1)
    .sort((a, b) => b.length - a.length)
    .map((root) => root.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  const pattern = new RegExp(`(?:${roots.join('|')})[^\\s:"'\`()[\\]{}<>]*`, 'g')
  return text.replace(pattern, (path) => `<path>/${path.slice(path.lastIndexOf('/') + 1)}`)
}

/** The last DETAIL_CHARS of text from a line's start: a compiler's last lines say what failed. */
function tail(text: string): string {
  const trimmed = text.trim()
  if (trimmed.length <= DETAIL_CHARS) return trimmed
  const end = trimmed.slice(-DETAIL_CHARS)
  return end.slice(end.indexOf('\n') + 1)
}

/** Whether path is, once made, this account's own folder, never a link, that no other account can write in: only then
 *  is a binary in it this account's build (as cli/src/__fixtures__/vitestRun.ts own()). */
function privateFolder(path: string): boolean {
  try {
    mkdirSync(path, { recursive: true, mode: 0o700 })
    const info = lstatSync(path)
    return info.isDirectory() && (!process.getuid || info.uid === process.getuid()) && (info.mode & 0o022) === 0
  } catch {
    return false
  }
}

export async function buildProSim(given: Partial<ProSimDeps> = {}): Promise<ProSimBuilt | ProSimGap> {
  const deps: ProSimDeps = { ...proSimDeps({ execFile }), ...given }
  const named = deps.env[PRO_SIM_FIRMWARE]
  const fw = named ? resolve(named) : CHECKOUT_FW
  const firmware: ProSimFirmware = named ? 'PRO_SIM_FIRMWARE' : 'this checkout'
  // Windows has no cc the sim builds with: nothing is run to learn it.
  if (deps.platform === 'win32') return { reason: 'no cc', firmware, commit: null }
  const git = await deps.run('git', ['-C', fw, 'rev-parse', '--short', 'HEAD'], PROBE_MS)
  const commit = git.code === 0 && git.stdout.trim() ? git.stdout.trim() : null
  const gap = (reason: string): ProSimGap => ({ reason, firmware, commit })
  if (!(await deps.has('cc'))) return gap('no cc')
  if (!privateFolder(deps.cache)) return gap('cache not private')

  // pro_sim.sh's default, `${IDF_PATH:-$HOME/esp/esp-idf-5.5.4}`, but from the account's home: under vitest HOME is a
  // temp folder. pro_sim.sh gets IDF_PATH on its command line below, so its own default is never used.
  const idf = deps.env.IDF_PATH || join(deps.home, 'esp', 'esp-idf-5.5.4')
  const cjson = join(idf, 'components', 'json', 'cJSON')
  const hash = existsSync(join(cjson, 'cJSON.c')) ? inputsHash(fw, cjson) : null
  const folder = hash && join(deps.cache, hash)
  const bin = folder && join(folder, 'pro_sim')
  // The folder only ever appears by the rename below, so one with its binary is a finished build.
  if (bin && existsSync(bin)) return { bin, firmware, commit }
  if ((await deps.run('python3', ['-c', 'import PIL'], PROBE_MS)).code !== 0) return gap('no python3 with Pillow')
  if (!folder || !bin) return gap('no cJSON at IDF_PATH')

  // A folder of this build's own: a build of the same inputs started beside it never sees half a binary.
  const out = `${folder}.${process.pid}-${randomBytes(4).toString('hex')}`
  try {
    // IDF_PATH on the command line: pro_sim.sh compiles the cJSON hashed above, whatever env the caller's process has.
    const built = await deps.run('env', [`IDF_PATH=${idf}`, 'bash', join(TEST, 'pro_sim.sh'), fw, out], COMPILE_MS)
    if (built.code !== 0) return { ...gap('compile failed'), detail: tail(redactPaths(built.stderr, deps.home)) }
    // An input edited while it compiled leaves a binary of neither version: it must not stand under the old name.
    if (inputsHash(fw, cjson) !== hash) return gap('inputs changed during the build')
    try {
      renameSync(out, folder)
    } catch (error) {
      // Another build of the same inputs renamed first: its binary is this one's.
      if (existsSync(bin)) return { bin, firmware, commit }
      // A folder whose binary is gone is no build: this one takes its place.
      rmSync(folder, { recursive: true, force: true })
      renameSync(out, folder)
    }
    return { bin, firmware, commit }
  } finally {
    rmSync(out, { recursive: true, force: true })
  }
}

/** Whether path, resolved, is under the folder outDir: the sim writes a png only there. */
export function insideOut(outDir: string, path: string): boolean {
  const rel = relative(resolve(outDir), resolve(path))
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}
