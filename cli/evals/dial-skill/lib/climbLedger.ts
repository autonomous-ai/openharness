import { execFileSync } from 'node:child_process'
import { appendFileSync, linkSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** Claude Code units (agent runs, probes, judge, proposer and audit calls) and Codex runs. */
export interface Units { claude: number; codex: number }

/** The ledger and the run lock of the repo `dir` is in, in a folder of git's common dir: every worktree of the repo
 *  shares it, so a climb in one checkout and an audit in another book to one ledger and take one lock. */
export function climbFiles(dir: string): { ledger: string; lock: string } {
  const common = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: dir, encoding: 'utf8', stdio: 'pipe', timeout: 10_000 }).trim()
  const shared = join(common, 'dial-climb')
  mkdirSync(shared, { recursive: true })
  return { ledger: join(shared, 'climb-ledger.jsonl'), lock: join(shared, 'climb.lock') }
}

/** Books a pass's units before it starts: a record of spend, which caps nothing. A pass that was killed leaves its
 *  reservation with no settle. */
export function reserve(file: string, e: { id: string; who: string } & Units): void {
  append(file, { kind: 'reserve', at: new Date().toISOString(), ...e })
}

/** Books what a reserved pass used, read back from its rows. */
export function settle(file: string, e: { id: string } & Units): void {
  append(file, { kind: 'settle', at: new Date().toISOString(), ...e })
}

function append(file: string, line: object): void {
  const text = readOrEmpty(file)
  // A line torn by a killed writer stays a line of its own, so this one still reads.
  const apart = text === '' || text.endsWith('\n') ? '' : '\n'
  appendFileSync(file, `${apart}${JSON.stringify(line)}\n`)
}

function readOrEmpty(file: string): string {
  try {
    return readFileSync(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return ''
    throw error
  }
}

/** One climb or audit at a time on this computer, as two would draw on the same logins at once. The returned function
 *  releases the lock. */
export function holdRunLock(file: string): () => void {
  take(file)
  return () => {
    // A lock taken over from this process, as from one taken for dead, is its new holder's.
    if (holderOf(file) === process.pid) rmSync(file, { force: true })
  }
}

function take(file: string): void {
  // Written whole before it becomes the lock, so no one reads a lock that names no holder yet and takes it for dead.
  const mine = `${file}.${process.pid}.tmp`
  writeFileSync(mine, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }))
  try {
    try {
      linkSync(mine, file)
      return
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
    const pid = holderOf(file)
    // Named in full: a lock left by a dead holder whose pid was reused refuses until a person removes it.
    if (pid !== null && alive(pid)) throw new Error(`another climb or audit runs here (pid ${pid}); if none does, remove ${file}`)
    // Its holder died without releasing it. Replaced in one step, the lock is never gone, so no third process finds it
    // free between a removal and a new lock.
    renameSync(mine, file)
  } finally {
    rmSync(mine, { force: true })
  }
}

/** The pid a lock file names; null when there is none, or none that reads. */
function holderOf(file: string): number | null {
  let pid: unknown
  try { pid = (JSON.parse(readOrEmpty(file)) as { pid?: unknown } | null)?.pid } catch { return null }
  // 0 and below would signal a whole process group.
  return Number.isInteger(pid) && (pid as number) > 0 ? pid as number : null
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // EPERM: it lives, under another user.
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}
