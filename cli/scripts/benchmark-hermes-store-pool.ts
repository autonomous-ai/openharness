/** How long Hermes's native store pool takes to read, and how much memory one read takes (#5291). The pool's ceiling
 * is set by memory: a key the seek compares is loaded whole (case d). Its time is set by the walk budget: the repair
 * scan reads at most 32 MiB of session rows, whatever the file's size (case e). Each lookup goes through the core's
 * own callers, on a read thread as in the core, against synthetic stores in a temporary folder: never a real Hermes
 * home, never the daemon.
 * Adapted from #5216's `large-hermes-identity-bench.ts` (Tonbaumeister).
 *
 * Run from cli/:
 *   node --import tsx scripts/benchmark-hermes-store-pool.ts run <a|b|c|d|e> <MiB> [--dir <folder>] [--samples <n>]
 *     builds the case in a new hermes-store-pool- folder under --dir (default the OS temp folder), runs one sample it
 *     does not count (it warms the file cache), then --samples (default 5), prints a summary, removes the folder.
 *   node --import tsx scripts/benchmark-hermes-store-pool.ts build <a|b|c|d|e> <MiB> [--dir <folder>]
 *     builds the case and prints its store folder; the caller removes it.
 *   node --import tsx scripts/benchmark-hermes-store-pool.ts sample <a|b|c|d|e> --dir <store folder>
 *     one sample of a built store (a cold sample drops the page cache between `build` and this).
 * Each sample prints {case, mib, ms, rssBeforeMiB, maxRssMiB, outcome}; `run` ends with
 * {case, mib, platform, arch, node, sqlite, storeBytes, samples, worstMs, worstMaxRssMiB, outcomes}.
 *
 * Cases, each filled to the size given less 1 MiB:
 *   a  one session row beside a history table of large blobs: the pages the repair scan never walks.
 *   b  8,193 session rows, each selected column behind a large value: the repair scan's worst walk, held at its row
 *      limit after reading every row. Where its rows pass 32 MiB, the pool refuses the scan before the walk.
 *   c  the default home and five profiles in the (b) shape, 8,190 rows in all: the walk spread over six stores.
 *   d  the hook's source lookup, where the seek compares (and so loads) one key of nearly the whole store.
 *   e  (b) with the walk at the budget: 8,193 session rows of 32 MiB less one byte in all, the rest a history table
 *      as in (a).
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { arch, platform, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { performance } from 'node:perf_hooks'
import { fileURLToPath } from 'node:url'

const MIB = 1024 * 1024
const CASES = ['a', 'b', 'c', 'd', 'e'] as const
type Case = typeof CASES[number]
const PROFILES = ['p1', 'p2', 'p3', 'p4', 'p5']
const LOOKED_UP = '20261214_000000_abcd'
const ELSEWHERE = '/bench/elsewhere'
// Fractional, so it is kept as a REAL's 8 bytes, as Hermes's time.time() is: an integral REAL is stored as an integer.
const STARTED_AT = 1_765_700_000.5
// SQLite refuses one value past 1,000,000,000 bytes, so large history is many rows.
const HISTORY_ROW = 64 * MIB
const MAX_KEY = 999_000_000
// The repair scan's row limit (sessionRepair.ts, 8,192) and one more: the pool refuses the scan at that row.
const SCAN_ROWS = 8193
// storePool.ts `MAX_SCAN_BYTES`: the repair scan's walk budget, the session rows' summed bytes.
const WALK_BYTES = 32 * MIB
// Case (e)'s pads: its rows' selected bytes, `started_at` aside (REAL, which the pool does not count), sum to one byte
// under the budget. 32 MiB does not divide by 8,193 rows, so WALK_WIDER rows take one byte more.
const WALK_ROW = Math.floor((WALK_BYTES - 1) / SCAN_ROWS)
const WALK_PAD = WALK_ROW - (LOOKED_UP.length + 'cli'.length + ELSEWHERE.length)
const WALK_WIDER = WALK_BYTES - 1 - WALK_ROW * SCAN_ROWS
// The case and candidate of a built store folder, for its samples. Hermes reads nothing of it.
const MARK = 'bench.json'
// A sample is one lookup under a 2 s deadline; past this its process is stuck, not slow.
const SAMPLE_TIMEOUT_MS = 120_000

interface Sample { case: Case; mib: number; ms: number; rssBeforeMiB: number; maxRssMiB: number; outcome: string }

const USAGE = 'usage: run <a|b|c|d|e> <MiB> [--dir <folder>] [--samples <n>] | build <a|b|c|d|e> <MiB> [--dir <folder>]'
  + ' | sample <a|b|c|d|e> --dir <store folder>'
function usage(): never {
  console.error(USAGE)
  process.exit(2)
}

const args = process.argv.slice(2)
function option(name: string): string | undefined {
  const at = args.indexOf(name)
  if (at < 0) return undefined
  const value = args[at + 1]
  if (value === undefined) usage()
  args.splice(at, 2)
  return value
}
const dirOption = option('--dir')
const samplesOption = option('--samples')
const [command, caseArg, mibArg] = args
if (!CASES.includes(caseArg as Case)) usage()
const kase = caseArg as Case

const round = (n: number): number => Math.round(n * 10) / 10

// node:sqlite's own class, for writing the fixtures; the reads under measure go through the core's reader.
const { DatabaseSync } = process.getBuiltinModule('node:sqlite')
type Database = InstanceType<typeof DatabaseSync>

/** A store written fast, then left as Hermes leaves it idle: in WAL mode, checkpointed and closed. */
function writeStore(path: string, fill: (db: Database) => void): void {
  const db = new DatabaseSync(path)
  try {
    db.exec('PRAGMA journal_mode = OFF; PRAGMA synchronous = OFF;')
    fill(db)
    const mode = db.prepare('PRAGMA journal_mode = WAL').get()?.journal_mode
    if (mode !== 'wal') throw new Error(`the store did not take WAL mode (${String(mode)})`)
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
  } finally { db.close() }
}

const PADDED = 'CREATE TABLE sessions (pad TEXT, id TEXT PRIMARY KEY, source TEXT, cwd TEXT, started_at REAL)'
function padRows(db: Database, rows: number, pad: number, first: number): void {
  db.prepare('WITH RECURSIVE n(i) AS (SELECT ? UNION ALL SELECT i + 1 FROM n WHERE i < ?)'
    + " INSERT INTO sessions SELECT printf('%.*c', ?, 'p'), printf('20261214_%06d_abcd', i), 'cli', ?, ? FROM n")
    .run(first, first + rows - 1, pad, ELSEWHERE, STARTED_AT)
}

/**
 * The bytes one more row of the (b) shape with [pad] adds to a large store, measured on a small one in memory: the
 * rows after the first 256, as a table's first rows pack tighter than the rest (at a 1,303-byte pad, measured: 1,376
 * bytes a row over the first 128, 2,080 from the 256th on).
 */
function rowBytes(pad: number): number {
  const probe = 256
  const db = new DatabaseSync(':memory:')
  try {
    db.exec(PADDED)
    padRows(db, probe, pad, 0)
    const before = pragma(db, 'page_count')
    padRows(db, probe, pad, probe)
    return (pragma(db, 'page_count') - before) * pragma(db, 'page_size') / probe
  } finally { db.close() }
}

function pragma(db: Database, name: 'page_count' | 'page_size'): number {
  return (db.prepare(`PRAGMA ${name}`).get() as Record<string, number>)[name]
}

/**
 * Fills the store up to [target] bytes with a history table of blobs, beside the rows already in it. A blob takes
 * `N / (pageSize - 4)` pages, as an overflow page keeps 4 bytes for the next one's number: a fixed 1 MiB margin falls
 * short as the store grows (T6: case (a) at 1024 MiB passed its size by 28,672 bytes). So the blobs fill the pages
 * left, each page's share less those 4 bytes.
 */
function fillHistory(db: Database, target: number): void {
  db.exec('CREATE TABLE history (body BLOB)')
  const pageSize = pragma(db, 'page_size')
  const total = Math.floor((target - pragma(db, 'page_count') * pageSize) / pageSize) * (pageSize - 4)
  if (total <= 0) throw new Error('the session rows leave no room for history')
  const insert = db.prepare('INSERT INTO history VALUES (zeroblob(?))')
  for (let left = total; left > 0; left -= HISTORY_ROW) insert.run(Math.min(HISTORY_ROW, left))
}

/**
 * The pads that fill [target] bytes with [rows] rows of the (b) shape: `wider` rows of `pad + 1`, the rest of `pad`.
 * A row costs its pad and more (its cell, its index entry, its share of a part-filled page), and that cost moves in
 * steps of a page's share as the pad grows: one pad for every row, `floor(T / rows)`, put a 256 MiB store at 256.8 MiB
 * (measured), past its candidate, where the pool is held before a row is read, and the largest one that fits can fall
 * a whole step short (5% at 256 MiB, measured). So the largest pad that fits, then as many rows one byte wider (one
 * step dearer) as still fit.
 */
function fitPads(target: number, rows: number): { pad: number; wider: number } {
  const fits = (pad: number): boolean => rowBytes(pad) * rows <= target
  let low = 0
  let high = Math.floor(target / rows)
  if (!fits(low)) throw new Error(`${rows} rows do not fit in ${target} bytes`)
  // The cost only grows with the pad, so the largest pad that fits is found by halving.
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if (fits(middle)) low = middle
    else high = middle - 1
  }
  const cost = rowBytes(low)
  const step = rowBytes(low + 1) - cost
  return { pad: low, wider: step > 0 ? Math.min(rows, Math.floor((target - cost * rows) / step)) : 0 }
}

function paddedStore(db: Database, rows: number, target: number, first: number): void {
  const { pad, wider } = fitPads(target, rows)
  db.exec(PADDED)
  if (wider) padRows(db, wider, pad + 1, first)
  padRows(db, rows - wider, pad, first + wider)
}

function build(kase: Case, mib: number, folder: string): void {
  const target = mib * MIB - MIB
  const store = (home: string): string => join(home, 'state.db')
  if (kase === 'a') {
    writeStore(store(folder), (db) => {
      db.exec('CREATE TABLE sessions (id TEXT PRIMARY KEY, source TEXT, cwd TEXT, started_at REAL)')
      db.prepare("INSERT INTO sessions VALUES (?, 'cli', ?, ?)").run(LOOKED_UP, ELSEWHERE, STARTED_AT)
      fillHistory(db, target)
    })
  } else if (kase === 'b') {
    writeStore(store(folder), db => paddedStore(db, SCAN_ROWS, target, 0))
  } else if (kase === 'e') {
    writeStore(store(folder), (db) => {
      db.exec(PADDED)
      padRows(db, WALK_WIDER, WALK_PAD + 1, 0)
      padRows(db, SCAN_ROWS - WALK_WIDER, WALK_PAD, WALK_WIDER)
      // The sum the pool's walk takes, so the case measures the walk at the budget and is never refused for it.
      const walked = (db.prepare('SELECT sum(octet_length(pad) + octet_length(id) + octet_length(source)'
        + ' + octet_length(cwd)) AS walked FROM sessions').get() as { walked: number }).walked
      if (walked !== WALK_BYTES - 1) throw new Error(`the case e session rows are ${walked} bytes, not one under the ${WALK_BYTES} walk budget`)
      fillHistory(db, target)
    })
  } else if (kase === 'c') {
    const homes = [folder, ...PROFILES.map(name => join(folder, 'profiles', name))]
    homes.forEach((home, i) => {
      mkdirSync(home, { recursive: true })
      writeStore(store(home), db => paddedStore(db, 1365, Math.floor(target / 6), i * 1365))
    })
  } else {
    // A key that sorts before the looked-up id: the seek compares it, so SQLite loads it (a 64 MiB key sorting after
    // it was never loaded, measured: 45 MiB RSS against 110 MiB).
    writeStore(store(folder), (db) => {
      db.exec('CREATE TABLE sessions (id TEXT PRIMARY KEY, source TEXT, cwd TEXT, started_at REAL) WITHOUT ROWID')
      db.prepare("INSERT INTO sessions VALUES (?, 'cli', ?, ?)").run(LOOKED_UP, ELSEWHERE, STARTED_AT)
      db.prepare("INSERT INTO sessions VALUES (printf('%.*c', ?, '1'), 'cli', ?, ?)")
        .run(Math.min(target - MIB, MAX_KEY), ELSEWHERE, STARTED_AT)
    })
  }
  const bytes = storeBytes(folder)
  if (bytes > mib * MIB) throw new Error(`the case ${kase} store is ${bytes} bytes, past its ${mib} MiB`)
  writeFileSync(join(folder, MARK), JSON.stringify({ case: kase, mib }))
}

/** The pool's bytes as the core counts them: each home's store with its WAL and rollback journal. */
function storeBytes(folder: string): number {
  let bytes = 0
  for (const home of [folder, ...PROFILES.map(name => join(folder, 'profiles', name))]) {
    for (const suffix of ['', '-wal', '-journal']) {
      try { bytes += statSync(join(home, `state.db${suffix}`)).size } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
    }
  }
  return bytes
}

/** One lookup in this process, which loads the tree only once its home is a throwaway one. */
async function sample(kase: Case, store: string): Promise<Sample> {
  const mark = JSON.parse(readFileSync(join(store, MARK), 'utf8')) as { case: Case; mib: number }
  if (mark.case !== kase) throw new Error(`the store was built for case ${mark.case}, not ${kase}`)
  // Before any module of the tree loads: a module that resolves a path under the home at load time lands here,
  // never in the person's own, and Hermes's home is the store.
  const home = mkdtempSync(join(tmpdir(), 'hermes-store-pool-home-'))
  try {
    process.env.HOME = home
    process.env.USERPROFILE = home
    for (const [name, folder] of [['ADAPTER_DATA_DIR', 'data'], ['ADAPTER_RUNTIME_DIR', 'runtime'], ['HARNESS_AUTH_DIR', 'auth']]) {
      process.env[name] = join(home, folder)
      mkdirSync(process.env[name]!)
    }
    process.env.HERMES_HOME = store
    delete process.env.HARNESS_ENV_FILE
    delete process.env.DOTENV_CONFIG_PATH
    const { enableOffThreadSqlite, resetOffThreadSqlite } = await import('../src/lib/sqliteThread.js')
    const { findLiveSession } = await import('../src/lib/sessionRepair.js')
    const { readStorePool } = await import('../src/engines/kit/storePool.js')
    const { storeSourceQuery } = await import('../src/engines/kit/storeSource.js')
    const { HERMES_HOMES, HERMES_SOURCE } = await import('../src/engines/hermes/contract.js')
    const { IdentityReadUnavailable } = await import('../src/engines/kit/identityScan.js')

    // As the core reads (core/main.ts): on a read thread, with each read's value limit. This process starts the
    // thread in the timed lookup, so the time is an upper bound on the core's, whose threads are running.
    enableOffThreadSqlite()
    const lookup = kase === 'd'
      // The hook's source lookup, as hookServer.ts `inspectHermesKind` asks it.
      ? async (): Promise<string> => {
        const rows = await readStorePool(HERMES_HOMES, store, {
          sql: columns => storeSourceQuery(HERMES_SOURCE, columns), params: [LOOKED_UP], maxRows: 1,
          maxBuffer: HERMES_SOURCE.maxBuffer, columns: ['id', 'source'], pointKey: 'id',
        })
        return rows.length ? `rows: ${rows.length}` : 'none'
      }
      // The repair scan, for a folder no row names: it walks every row.
      : async (): Promise<string> => await findLiveSession('hermes', join(store, 'work'), Date.now()) ? 'rows: 1' : 'none'
    const rssBefore = process.memoryUsage().rss
    const start = performance.now()
    let outcome: string
    try { outcome = await lookup() } catch (error) {
      if (!(error instanceof IdentityReadUnavailable)) throw error
      outcome = `held: ${/^Conversation identity is held: (.*)\.$/.exec(error.message)?.[1] ?? error.message}`
    }
    const ms = performance.now() - start
    // A read past the deadline finishes on its thread after the caller is answered; the reset waits for it, so the
    // peak counts the whole read.
    await resetOffThreadSqlite()
    return { case: kase, mib: mark.mib, ms: round(ms), rssBeforeMiB: round(rssBefore / MIB),
      maxRssMiB: round(process.resourceUsage().maxRSS / 1024), outcome }
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
}

/** A sample in a fresh process: no handle, page or heap of an earlier sample is kept. */
function sampleProcess(kase: Case, store: string): Sample {
  const child = spawnSync(process.execPath, [...process.execArgv, fileURLToPath(import.meta.url), 'sample', kase, '--dir', store],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], timeout: SAMPLE_TIMEOUT_MS })
  if (child.error) throw child.error
  if (child.status !== 0) throw new Error(`a sample exited with ${child.status ?? child.signal}`)
  const line = child.stdout.trim().split('\n').at(-1)
  if (!line) throw new Error('a sample printed nothing')
  return JSON.parse(line) as Sample
}

function positive(value: string | undefined, fallback?: number): number {
  const n = value === undefined ? fallback : Number(value)
  if (n === undefined || !Number.isInteger(n) || n < 1) usage()
  return n
}

if (command === 'sample') {
  if (!dirOption) usage()
  console.log(JSON.stringify(await sample(kase, resolve(dirOption))))
} else if (command === 'build' || command === 'run') {
  const mib = positive(mibArg)
  // Case (d)'s key is the candidate less 2 MiB.
  if (mib < 3) usage()
  const samples = positive(samplesOption, 5)
  const folder = mkdtempSync(join(resolve(dirOption ?? tmpdir()), 'hermes-store-pool-'))
  const remove = (): void => rmSync(folder, { recursive: true, force: true })
  if (command === 'build') {
    try { build(kase, mib, folder) } catch (error) { remove(); throw error }
    console.log(folder)
  } else {
    // An interrupted run leaves no store behind either: the signal ends the sample first, then this.
    const interrupted = (): void => { remove(); process.exit(130) }
    process.once('SIGINT', interrupted)
    process.once('SIGTERM', interrupted)
    try {
      build(kase, mib, folder)
      const bytes = storeBytes(folder)
      sampleProcess(kase, folder)
      const taken: Sample[] = []
      for (let i = 0; i < samples; i++) {
        const one = sampleProcess(kase, folder)
        console.log(JSON.stringify(one))
        taken.push(one)
      }
      console.log(JSON.stringify({
        case: kase, mib, platform: platform(), arch: arch(), node: process.version, sqlite: process.versions.sqlite,
        storeBytes: bytes, samples: taken.length, worstMs: Math.max(...taken.map(s => s.ms)),
        worstMaxRssMiB: Math.max(...taken.map(s => s.maxRssMiB)), outcomes: [...new Set(taken.map(s => s.outcome))],
      }))
    } finally { remove() }
  }
} else {
  usage()
}
