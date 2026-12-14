# Hermes sessions on large native stores (#5291) Implementation Plan

> **For agentic workers:** REQUIRED: run this plan as [docs/joining/phases.md](../joining/phases.md) phase 3 says,
> task by task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Hermes store pool over 64 MiB, up to a measured ceiling, is read again, so its sessions admit and repair on
macOS, Windows and Linux, with memory per read flat whatever a selected value's size.

**Architecture:** Three bounds replace the 64 MiB file-size proxy, all in the core's one SQLite read path. (1) The
native reader takes an optional value limit (SQLite's `limits.length`), which only `readStorePool` asks for, equal to
each read's reply cap; every other read runs at SQLite's default. (2) Every column a pool query selects is read through
`octet_length`, so SQLite never loads an oversized value; the value limit enforces it. (3) The pool's ceiling rises to
the largest of 256 MiB, 512 MiB and 1 GiB that a bench measures as fast and small enough on three platforms; WAL and
journal bytes keep a 64 MiB cap of their own. The ceiling is built at a provisional 1 GiB so the bench can measure every
candidate through the real code, and set once the numbers are in (T6, then T7).

**Tech Stack:** TypeScript, Node 24.22.2 `node:sqlite` (SQLite 3.53.4), vitest, tsx for the bench.

**Spec:** [docs/plans/2026-12-14-hermes-large-stores-design.md](2026-12-14-hermes-large-stores-design.md)

## Global Constraints

- Fix only, in the core: no new record, setting, feature, child process or second read path. Reads stay on the core's
  read threads (`lib/sqliteThread.ts`, #1906); a read that passes the 2 s deadline finishes on its thread (accepted).
- Guards, `octet_length(x) <= n`, replacing `length(CAST(x AS BLOB))`; an oversized value reads as NULL with today's
  caller outcome: `id`, `source`, `created_source` 128 bytes, NUL check kept; repair's `cwd` 4,096 bytes;
  `HERMES_SESSION_PANE` `s.id` through the id guard and `m.value` 1 MiB (`1 << 20`, its reply cap) before
  `json_extract`; the pool's schema probe `sqlite_schema.sql` 16,384 bytes.
- Value limit: pool reads only, equal to each read's reply cap (schema probe 20,000; `pragma_table_xinfo` 32,768; the
  query its `maxBuffer`). Every read that asks none runs at SQLite's default, 1,000,000,000, because handles are cached
  and shared. No limit on a binding without `limits` or on the `sqlite3` CLI path.
- WAL + journal bytes across the pool: 64 MiB. Pool ceiling (DB + WAL + journal of the distinct stores): one of 256 MiB,
  512 MiB, 1 GiB. Reasons, exactly: `the native store pool exceeds the <N> MiB read limit`,
  `the native store journals exceed the 64 MiB read limit`; they reach today's hold and log lines unchanged.
- Ceiling rule: the largest candidate whose worst warm sample of bench cases (b) and (c) is at most 500 ms on macOS,
  Windows and Linux, whose worst forced-cold Linux sample of (b) and (c) is under 2,000 ms, and whose case (d) peak RSS
  is at most 1 GiB on every platform.
- Every existing fence stays: schema and primary-key checks, file evidence and its final verification, row ceilings
  (`maxRows`, 8,192 per pool), reply ceilings, the 2 s deadline.
- Unit fixtures stay under 70 MiB (the spec's 65 MiB history store, one 40 MiB + 1 byte value); hundreds of MiB only in
  the bench. A test value meant to exceed a value limit is larger than one 4 KiB page (16,384 bytes or more) and its
  limit is 4,096 or more: SQLite checks a value kept on its row's own page against the limit before any guard can skip
  it (measured), which never happens at the pool's real limits.
- Core files changed, all already in `cli/src/architecture.coreFiles.txt`: `lib/sqliteBuiltin.ts`, `lib/sqliteThread.ts`,
  `lib/sqliteRead.ts`, `engines/kit/storePool.ts`, `engines/hermes/contract.ts`, `lib/sessionRepair.ts`. No new core
  file and no new spec file, so neither list changes.
- Local runs: `export PATH=/Users/macken/harnesses/node-v24.22.2-darwin-arm64/bin:$PATH`, from `cli/`.
- Comments say why and name #5291 or the measurement. No paths or content in logs or errors.

## Review Focus

1. **A store whose schema holds a CREATE statement longer than a read's value limit** (an FTS table or a long trigger
   Hermes adds). SQLite parses the whole schema when a fresh handle prepares its first statement, and under a 20,000-byte
   limit that parse fails (measured: a 51 KB CREATE). The limit is therefore set after `prepare` and before the rows are
   read; the schema always parses at the default. Pinned in T1.
2. **Another read on a handle a pool read left lowered** (Hermes's own source reads in `engines/identities.ts` share the
   store's cached handle). It must run at SQLite's default. Pinned in T1, in-thread and on a read thread.
3. **A Node whose `node:sqlite` has no `limits`** (`engines` allows 22.15). A pool read must work as today, bounded by
   the guards. Pinned in T1.
4. **The same statement asked with and without a value limit at once** (the pool's source query and
   `identities.ts`'s are the same SQL, parameters and reply cap). The read threads must not hand one the other's answer.
   Pinned in T1.
5. **A selected column the store declares REAL** (Hermes's own `started_at`, or any column a hostile store declares
   REAL). SQLite adds a REAL-affinity step after reading such a column, so `typeof` and `octet_length` load it whole
   (measured; EXPLAIN shows no skip flag). No guard can help; the value limit fails the read as `transient`. Pinned in T2.
   So `started_at` gets no guard: it would load anyway.

---

### Task T1: Value limit in the native reader

Short name: `value limit in reader` · Effort: `xhigh` (the read path every store engine shares; handle cache; read-thread
coalescing) · Depends on: none

**Files:**
- Modify: `cli/src/lib/sqliteBuiltin.ts` (`NATIVE_READER` `read`, `DatabaseLike`, `NativeReader`, `readBuiltin`)
- Modify: `cli/src/lib/sqliteThread.ts` (`Read`, `readOffThread`, its coalescing key, the thread's message handler)
- Modify: `cli/src/lib/sqliteRead.ts` (`SqliteReadOptions`, `sqliteReadAll`)
- Test: `cli/src/lib/sqliteRead.spec.ts`, `cli/src/lib/sqliteThread.spec.ts`

**Interfaces:**
- Produces: `SqliteReadOptions.maxValueBytes?: number` (doc: the longest string or blob the statement may load, SQLite's
  `limits.length`; unset, SQLite's default; only the native store pool asks one, #5291; the CLI path ignores it).
- Produces: `readBuiltin(Database, dbPath, sql, params, busyTimeoutMs, maxValueBytes?: number): SqliteReadResult`;
  `readOffThread(dbPath, sql, params, busyTimeoutMs, timeoutMs, maxBuffer, maxValueBytes?: number)`;
  `NATIVE_READER`'s `read(dbPath, sql, params, busyTimeoutMs, maxValueBytes)`; `DatabaseLike.limits?: { length: number }`.
- A refused value fails the read as today's failures do: `{ ok: false, reason: 'transient' }`, error message
  `string or blob too big` (SQLite's).

- [ ] **Step 1: Write the failing tests**

In `sqliteRead.spec.ts`, inside the `via ${name}` loop (all three paths):

```ts
it('refuses a value past the read\'s value limit, and the next read that asks none reads it whole', async () => {
  run(db, "INSERT INTO message VALUES ('m6','ses_big',6,printf('%.*c',16384,'x'));")
  const query = 'SELECT data FROM message WHERE id = ?;'
  // A limited read that succeeds leaves its cached handle at the lowered limit.
  expect(await sqliteReadAll(db, 'SELECT id FROM message WHERE id = ?;', ['m1'], { maxValueBytes: 8192 }))
    .toEqual({ ok: true, via, rows: [{ id: 'm1' }] })
  const whole = await sqliteReadAll(db, query, ['m6'])
  expect(whole.ok && (whole.rows[0].data as string).length).toBe(16384)
  const limited = await sqliteReadAll(db, query, ['m6'], { maxValueBytes: 8192 })
  // The CLI takes no value limit: the guards alone bound what it loads (#5291).
  if (via === 'cli') { expect(limited.ok).toBe(true); return }
  expect(limited).toMatchObject({ ok: false, reason: 'transient' })
  expect((limited as { error: Error }).error.message).toMatch(/string or blob too big/)
})

it('reads a store whose schema is longer than the value limit, on a handle it opens', async () => {
  const wide = join(dir, 'wide.db')   // never opened: a fresh handle on every path
  run(wide, `CREATE TABLE wide (${Array.from({ length: 1000 }, (_, i) => `column_with_a_long_name_${i} TEXT`).join(', ')});`
    + "CREATE TABLE message (id TEXT PRIMARY KEY); INSERT INTO message VALUES ('m1');")
  expect(await sqliteReadAll(wide, 'SELECT id FROM message;', [], { maxValueBytes: 8192 })).toEqual({ ok: true, via, rows: [{ id: 'm1' }] })
})
```

Outside the loop, `withBuiltin`: `'reads under a value limit on a binding without limits, as the guards alone bound it'`:
`overrideBuiltinSqlite` with a class wrapping `builtinSqlite()!` that exposes only `prepare`, `exec` and `close`; a
16,384-byte value read with `{ maxValueBytes: 8192 }` comes back whole (`ok: true`, length 16,384).

In `sqliteThread.spec.ts` (runs on Windows too), with a `big` row of `printf('%.*c', 16384, 'x')` added in the test:

```ts
it('never hands a read that asks a value limit the answer of one that asks none', async () => {
  const query = 'SELECT data FROM message WHERE id = ?'
  const [limited, whole] = await Promise.all([
    sqliteReadAll(db, query, ['big'], { maxValueBytes: 8192 }), sqliteReadAll(db, query, ['big'])])
  expect(limited).toMatchObject({ ok: false, reason: 'transient' })
  expect(whole.ok && (whole.rows[0].data as string).length).toBe(16384)
})
```

- [ ] **Step 2: Run them and see them fail**

Run: `cd cli && npx vitest run src/lib/sqliteRead.spec.ts src/lib/sqliteThread.spec.ts`
Expected: FAIL: the limited reads come back `ok: true` (the option is ignored).

- [ ] **Step 3: Implement**

- `NATIVE_READER` `read`: after `open`, set the connection's `limits.length` to `1_000_000_000` (SQLite's default; a
  value above a build's hard bound is truncated by SQLite itself), then `prepare(sql)`, then, when `maxValueBytes` is a
  number, set `limits.length` to it, then `.all(...params)`. Skip both sets when the handle has no `limits`. Comment why
  the order: the schema parses at `prepare` and must parse at the default (a 51 KB CREATE failed under a 20,000 limit,
  measured), and a cached handle is shared with every other read of the store.
- `sqliteThread.ts`: carry `maxValueBytes` in `Read`, in the message to the thread and into `reader.read`; add it to the
  coalescing key (`maxValueBytes ?? null`), and say so in the header's "Coalesced" line.
- `sqliteRead.ts`: pass `options.maxValueBytes` to `readOffThread` and `readBuiltin`; `readCli` does not take it.

- [ ] **Step 4: Run them and see them pass**

Run: `cd cli && npx vitest run src/lib/sqliteRead.spec.ts src/lib/sqliteThread.spec.ts`
Expected: PASS.

- [ ] **Step 5: Commit** (red commit first, then this one): `git add` the five files; message names #5291.

---

### Task T2: Pool reads ask their value limit; the schema probe is guarded

Short name: `pool reads ask limit` · Effort: `high` · Depends on: T1 (`maxValueBytes`)

**Files:**
- Modify: `cli/src/engines/kit/storePool.ts` (`read` inside `readStorePool`; the schema probe statement and its check)
- Test: `cli/src/engines/kit/storePool.spec.ts`

**Interfaces:**
- Consumes: `SqliteReadOptions.maxValueBytes` (T1).
- Produces: every `readStorePool` read passes `maxValueBytes` equal to its `maxBuffer`. A value a pool query loads past
  it holds the lookup with today's reason `a native store query is unavailable`.

Two red/green cycles, in this order: the second test only fails once the limit is on.

- [ ] **Step 1: Write the failing tests (cycle A)**

- `'shares one deadline across stores and passes the remaining budget to SQLite'` expects
  `{ busyTimeoutMs: 250, timeoutMs: 2000, maxBuffer: 40 * 1024 * 1024, maxValueBytes: 40 * 1024 * 1024 }`.
- `'holds a value its query loads past the read\'s reply cap, without loading it'`: `store(home)`, then
  `ALTER TABLE sessions ADD COLUMN notes TEXT; UPDATE sessions SET notes = printf('%.*c', 16384, 'x')`;
  `pool(declared, home, { ...query, sql: 'SELECT id, notes FROM sessions WHERE cwd = ? LIMIT 2' })` rejects with
  `a native store query is unavailable` (`query.maxBuffer` is 4,096).
- `'holds a large value in a column the store declares REAL, which octet_length cannot skip'`: `store(home)`, then
  `UPDATE sessions SET started_at = printf('%.*c', 16384, 'x')`; the query
  `SELECT id, CASE WHEN octet_length(started_at) <= 64 THEN started_at END AS started_at FROM sessions WHERE cwd = ? LIMIT 2`
  rejects with `a native store query is unavailable`. Comment: Review Focus 5.

- [ ] **Step 2: Run and see them fail**

Run: `cd cli && npx vitest run src/engines/kit/storePool.spec.ts`
Expected: FAIL: options lack `maxValueBytes`; both pool reads resolve.

- [ ] **Step 3: Pass `maxValueBytes: maxBuffer` in `read`** (comment: a value past the reply cap could never be
  answered, so SQLite refuses it instead of loading it, #5291).

- [ ] **Step 4: Run and see them pass; commit cycle A** (red commit, then green).

- [ ] **Step 5: Write the failing test (cycle B)**

`'holds a sessions schema past 16,384 bytes as unavailable, without loading it'`: in `home`, a `sessions` table with
today's four columns plus 1,000 `column_with_a_long_name_<n> TEXT` columns (a CREATE of about 34 KB, past the probe's
20,000 limit); `find()` rejects with `the native session table schema is unavailable`; `control.queries` stays empty.
Run as in Step 2. Expected: FAIL with `a native store query is unavailable` (`substr` loads the statement).

- [ ] **Step 6: Guard the probe**: select `CASE WHEN octet_length(sql) <= 16384 THEN sql END AS sql`; an oversized
  statement is NULL and fails the existing `typeof … !== 'string'` check with the same reason. Drop the
  `schema[0].sql.length > 16384` clause: a string the guard lets through is never longer (UTF-8 bytes ≥ UTF-16 units),
  so it would be a dead branch.

- [ ] **Step 7: Run and see it pass; commit cycle B** (red, then green).

---

### Task T3: Hermes column guards

Short name: `Hermes column guards` · Effort: `high` · Depends on: T2 (the pool's value limit turns these tests red; T1
through it)

**Files:**
- Modify: `cli/src/engines/hermes/contract.ts` (`HERMES_ID_SQL`, `HERMES_SOURCE_SQL`, `HERMES_CREATED_SOURCE_SQL`,
  `HERMES_SESSION_PANE.query`; a new `hermesTextSql`)
- Modify: `cli/src/lib/sessionRepair.ts:531-538` (the Hermes scan's `cwd`)
- Test: `cli/src/engines/hermes/contract.spec.ts`, `cli/src/hookServer.hermes.spec.ts`, `cli/src/hookServer.spec.ts`
  (the `a Hermes hook from its shared gateway` describe), `cli/src/engines/kit/storePool.spec.ts`

**Interfaces:**
- Produces: `export function hermesTextSql(column: string, maxBytes: number): string`, the one guard:
  `CASE WHEN typeof(<column>) = 'text' AND octet_length(<column>) <= <maxBytes> AND instr(CAST(<column> AS BLOB), x'00') = 0 THEN <column> END`.
  `HERMES_ID_SQL = hermesTextSql('id', 128)`, `HERMES_SOURCE_SQL = hermesTextSql('source', 128)`,
  `HERMES_CREATED_SOURCE_SQL = "CASE WHEN created_source IS NULL THEN '' ELSE " + hermesTextSql('created_source', 128) + ' END'`.
  The pane query selects `hermesTextSql('s.id', 128) AS id` and
  `CASE WHEN octet_length(m.value) <= 1048576 THEN json_extract(m.value, '$.policy.client_env_json') END AS client_env`,
  its bound the same constant as `HERMES_SESSION_PANE.maxBuffer`. Repair selects `hermesTextSql('cwd', 4096) AS cwd`;
  `started_at` stays unguarded (Review Focus 5).

- [ ] **Step 1: Write the failing tests**

- `contract.spec.ts`, `'reads a value past its guard as NULL, under a value limit it never loads'`: a store with
  `t (id TEXT, source TEXT, created_source TEXT, cwd TEXT)` and rows, in order: `['a'×128, 'cli', NULL, 'c'×4096]`,
  `['b'×129, 's'×129, 'd'×129, 'c'×4097]`, `[16,384 × 'x' in each]`, `['e\0f', 'cli\0tool', 'tui\0x', '/w\0x']`. Read
  `SELECT ${HERMES_ID_SQL} AS id, ${HERMES_SOURCE_SQL} AS source, ${HERMES_CREATED_SOURCE_SQL} AS created_source, ${hermesTextSql('cwd', 4096)} AS cwd FROM t ORDER BY rowid`
  through `sqliteReadAll` with `{ maxValueBytes: 8192 }`. Expect `ok: true` and rows
  `[{ id: 'a'×128, source: 'cli', created_source: '', cwd: 'c'×4096 }]` then three rows of all NULL. (Red: the import
  of `hermesTextSql`, and today's `CAST` fails the read.)
- `hookServer.hermes.spec.ts`,
  `it.each(['source', 'created_source'])('holds a %s past the read\'s value limit as an invalid record, as one past 128 bytes')`:
  a 2 MiB value (`'x'.repeat(2 << 20)`) as `[own, big]` (source) or `[local(n), 'local', big]` (created_source); after
  the hook, `held('the Hermes source record is invalid')` is true, `current().sessionId` is `''`, nothing registered.
- `hookServer.spec.ts`, `'is ignored, and says why, when its session\'s frozen policy is past 1 MiB, never reading it'`:
  the store helper's policy padded past 1 MiB (a `pad` field of `'p'.repeat(1 << 20)`) with
  `{ HARNESS_PANE: 'p2-0.5.80:%2005' }`; the reply is `{ ignored: true, reason: 'hermes_gateway_session_has_no_pane' }`,
  `resolveHookAgent` is not called, and no `console.log` line contains `session pane unreadable`.
- `storePool.spec.ts`, `'holds a working directory past the scan\'s value limit as invalid discovery evidence, without loading it'`:
  `store(home)`, `UPDATE sessions SET cwd = printf('%.*c', 41943041, 'x')` (40 MiB + 1, past the scan's limit);
  `find()` rejects with `invalid discovery evidence`.

- [ ] **Step 2: Run and see them fail**

Run: `cd cli && npx vitest run src/engines/hermes/contract.spec.ts src/hookServer.hermes.spec.ts src/hookServer.spec.ts src/engines/kit/storePool.spec.ts`
Expected: FAIL: `a native store query is unavailable` (hook and repair), `session pane unreadable` logged (pane),
missing export (contract).

- [ ] **Step 3: Implement as the Interfaces block says.** Comment at `hermesTextSql`: `octet_length` reads the stored
  length, not the value (a 256 MiB `cwd`: 47 ms and 48 MiB RSS against 112 ms and 304 MiB through `CAST`, #5291);
  SQLite skips the load only for a column without REAL affinity, and the pool's value limit holds the rest.

- [ ] **Step 4: Run and see them pass**, plus the specs that use the contract SQL elsewhere:
  `npx vitest run src/engines/identities.hermes.spec.ts src/engines/hermes/reader.spec.ts src/lib/sessionRepair.spec.ts`.
  Expected: PASS.

- [ ] **Step 5: Commit** (red, then green).

---

### Task T4: Journal cap and a provisional ceiling

Short name: `journal cap, ceiling` · Effort: `high` · Depends on: none

**Files:**
- Modify: `cli/src/engines/kit/storePool.ts:17` and `:110-129` (the caps), `:143-145` (the comment on what bounds page
  input)
- Test: `cli/src/engines/kit/storePool.spec.ts`

**Interfaces:**
- Produces: `MAX_POOL_BYTES = 1024 * 1024 * 1024`, commented as provisional until T7 sets it from T6's measurement
  (#5291); `MAX_JOURNAL_BYTES = 64 * 1024 * 1024`, the WAL + rollback journal bytes summed across the distinct stores
  (opening a store reads its WAL). Per store, after adding its bytes: the journals check, then the pool check. Reasons
  as in Global Constraints; at this task, `the native store pool exceeds the 1024 MiB read limit`.
- Produces (spec): `control.sizes: Map<string, bigint>`; `withId` becomes `withStat` and answers a listed path's size
  as well as its id, so a store past the ceiling is faked without writing one (NTFS allocates a truncated file);
  `const POOL_LIMIT = 1024n * 1024n * 1024n`, written out, not imported, so a change to the ceiling fails here first.

- [ ] **Step 1: Write the failing tests**

- `'reads a pool past 64 MiB whose history is in another table'`: `store(home)`, then
  `CREATE TABLE messages (body BLOB)` with 65 rows of `zeroblob(1048576)` (one recursive-CTE insert);
  `find()` resolves `{ sessionId: id, hermesHome: home }` and `read()` has length 1.
- Replace `'bounds %s database bytes before SQLite executes a query'` with:
  - `it.each(['main', 'aggregate'])('bounds the pool\'s %s bytes before SQLite executes a query')`: `main` sets the
    store's size to `POOL_LIMIT + 1n`; `aggregate` sets the default home's to `POOL_LIMIT / 2n` and a profile's to
    `POOL_LIMIT / 2n + 1n`; rejects with `the native store pool exceeds the 1024 MiB read limit`; `control.queries`
    empty.
  - `it.each(['wal', 'journal', 'aggregate'])('bounds %s journal bytes before SQLite executes a query')`: `wal` and
    `journal` truncate that file to 65 MiB as today; `aggregate` gives two stores a 33 MiB `-wal` each; rejects with
    `the native store journals exceed the 64 MiB read limit`; `control.queries` empty.

- [ ] **Step 2: Run and see them fail**

Run: `cd cli && npx vitest run src/engines/kit/storePool.spec.ts`
Expected: FAIL with `64 MiB read limit`.

- [ ] **Step 3: Implement as the Interfaces block says**; the comment at `:143-145` says the ceiling bounds the pages a
  query can walk and the guards and value limit bound what it loads.

- [ ] **Step 4: Run and see them pass; commit** (red, then green).

---

### Task T5: The pool bench

Short name: `pool bench script` · Effort: `high` · Depends on: none (it uses today's interfaces; T6 needs T1-T4 to
measure)

**Files:**
- Create: `cli/scripts/benchmark-hermes-store-pool.ts`

No red test: a measuring tool, not product behavior. One commit, verified by a small run and `npm run typecheck`.

**Interfaces:**
- Consumes: `readStorePool` (`engines/kit/storePool.ts`), `HERMES_HOMES`, `HERMES_SOURCE` (`engines/hermes/contract.ts`),
  `storeSourceQuery` (`engines/kit/storeSource.ts`), `findLiveSession` (`lib/sessionRepair.ts`),
  `enableOffThreadSqlite`, `resetOffThreadSqlite` (`lib/sqliteThread.ts`).
- Produces, run from `cli/` (cited in the PR as the way to reproduce its numbers):
  - `node --import tsx scripts/benchmark-hermes-store-pool.ts run <a|b|c|d> <MiB> [--dir <folder>] [--samples <n>]`:
    builds the case in a new `hermes-store-pool-` folder under `--dir` (default the OS temp folder), runs one sample it
    does not count (warms the file cache), then `--samples` (default 5), prints a summary line, removes the folder,
    also on failure.
  - `… build <a|b|c|d> <MiB> --dir <folder>`: builds and prints the store folder; `… sample <a|b|c|d> --dir <store folder>`:
    one sample. These two are the cold loop's (T6).
  - Each sample, a JSON line: `{ case, mib, ms, rssBeforeMiB, maxRssMiB, outcome }`. Summary:
    `{ case, mib, platform, arch, node, sqlite, storeBytes, samples, worstMs, worstMaxRssMiB, outcomes }`.

Header comment: what it measures (#5291), the run lines, never a real home or the daemon, adapted from #5216's
`large-hermes-identity-bench.ts` (Tonbaumeister). Decisions the code must follow:
- **Each sample is a fresh process** (`process.execPath` with the parent's `execArgv`). Before any module of the tree
  loads, it sets `HOME`, `USERPROFILE`, `ADAPTER_DATA_DIR`, `ADAPTER_RUNTIME_DIR`, `HARNESS_AUTH_DIR` to a throwaway
  folder and `HERMES_HOME` to the store folder, as `benchmark-dial-tab-read.ts` does. It calls `enableOffThreadSqlite()`
  as `core/main.ts` does, so reads run on a read thread with their value limits; the time includes starting that thread
  (an upper bound: the core's are running). `ms` is `performance.now()` around the lookup; `maxRssMiB` is
  `process.resourceUsage().maxRSS / 1024`; `rssBeforeMiB` is `process.memoryUsage().rss` before it.
- **Fixtures.** Target bytes `T = MiB × 1 MiB − 1 MiB`. Every store WAL, checkpointed (`TRUNCATE`) and closed, so it is
  read idle as Hermes leaves it. Ids `printf('20261214_%06d_abcd', n)`; `source` `'cli'`; `cwd` `'/bench/elsewhere'`.
  - (a) `sessions (id TEXT PRIMARY KEY, source TEXT, cwd TEXT, started_at REAL)`, one row; `history (body BLOB)` filled
    to `T` with rows of `zeroblob(64 MiB)` (SQLite caps one value at 1,000,000,000 bytes).
  - (b) `sessions (pad TEXT, id TEXT PRIMARY KEY, source TEXT, cwd TEXT, started_at REAL)`, 8,193 rows, each `pad`
    `floor(T / 8193)` bytes: the worst walk, every selected column behind a large value.
  - (c) the default home and profiles `p1`…`p5`, each the (b) shape with 1,365 rows and `T / 6` bytes (8,190 rows in
    all, under the pool's 8,192).
  - (d) `sessions (id TEXT PRIMARY KEY, source TEXT, cwd TEXT, started_at REAL) WITHOUT ROWID`: the looked-up row
    `20261214_000000_abcd`, and one row whose id is `printf('%.*c', K, '1')`, `K = min(T − 1 MiB, 999,000,000)`. It sorts
    before the looked-up id, so the seek compares and loads it (measured: a 64 MiB key sorting after it was never
    loaded, 45 MiB RSS against 110 MiB).
- **Lookups.** (a), (b), (c): the repair scan, `findLiveSession('hermes', join(dir, 'work'), Date.now())`, a folder no
  row names, so every row is walked; (b) ends held at the row limit after the full walk. (d): the hook's source lookup,
  `readStorePool(HERMES_HOMES, home, { sql: columns => storeSourceQuery(HERMES_SOURCE, columns), params: [id], maxRows: 1, maxBuffer: HERMES_SOURCE.maxBuffer, columns: ['id', 'source'], pointKey: 'id' })`,
  as `hookServer.ts` `inspectHermesKind` asks. `outcome` is `rows: <n>`, `none`, or `held: <reason>`.

- [ ] **Step 1: Write the script.**
- [ ] **Step 2: Verify**: `cd cli && node --import tsx scripts/benchmark-hermes-store-pool.ts run b 16 --samples 2`
  prints two sample lines and a summary whose outcomes are `held: a native store query exceeded its row limit`;
  `… run d 16 --samples 2` gives `rows: 1`; `… run a 16` and `… run c 16` give `none`; no `hermes-store-pool-` folder
  is left in the temp folder. `npm run typecheck` passes.
- [ ] **Step 3: Commit.**

---

### Task T6: Measure the candidates (tester)

Short name: `measure candidates` · Effort: `high` · Depends on: T1, T2, T3, T4, T5 · Runs as tester work, not an
implementer: no files change, nothing is committed. Its output is the numbers and the ceiling the rule picks.

One tester per machine; the Dell is shared and needs the leader's go first. Each runs at the feature branch's head after
T1-T5 land, in its own worktree or copy, and removes every store and copy it made. Candidates: 256, 512, 1024 MiB; cases
a, b, c, d.

- [ ] **macOS (Mac Studio):** `cd cli && for mib in 256 512 1024; do for c in a b c d; do node --import tsx scripts/benchmark-hermes-store-pool.ts run $c $mib; done; done`.
- [ ] **Linux (the Podman machine on the Mac Studio, Docker CLI context `podman`):** a container from
  `node:24.22.2-bookworm` (or the nearest 24.22 build; the summary names the Node it ran) holding the tree on its own
  disk (`git archive HEAD cli | docker exec -i <ctr> tar -x -C /work`, never a bind mount from macOS), `npm ci` in
  `/work/cli`, stores under `/var/tmp`. Warm: the macOS loop inside the container. Cold, per candidate and case:
  `build` once, then five times: on the Mac `podman machine ssh "sudo sh -c 'sync; echo 3 > /proc/sys/vm/drop_caches'"`,
  then `sample` in the container; record the VM's `Cached:` line of `/proc/meminfo` before and after the first drop.
  If the drop fails, stop and report: the Ubuntu VM through Leader01 is the fallback.
- [ ] **Windows (Dell, over SSH, after the leader's go):** the tester reads the login from
  `/Users/macken/harnesses/dell-ssh.txt` at run time and never prints, copies or quotes it. The branch head in a scratch
  folder on the Dell's local disk, Node 24.22.2, `npm ci`, the warm loop in PowerShell with `--dir` on that disk.
- [ ] **Report:** a table per platform (case × candidate: worst warm ms, worst cold ms on Linux, worst peak RSS MiB,
  outcomes, store bytes, Node and SQLite versions), the raw JSON lines (to the item, not committed), and the ceiling
  the rule in Global Constraints picks. If no candidate passes, stop and report to the leader: T7 waits for its answer.

---

### Task T7: Set the pool's ceiling

Short name: `set pool ceiling` · Effort: `medium` · Depends on: T6 (its chosen `<N>` and numbers)

**Files:**
- Modify: `cli/src/engines/kit/storePool.ts:17` (`MAX_POOL_BYTES` and its comment)
- Test: `cli/src/engines/kit/storePool.spec.ts` (`POOL_LIMIT` and the `<N> MiB` reason in T4's tests)

- [ ] **Step 1: Move the test to `<N>`**: `POOL_LIMIT` becomes `<N>n * 1024n * 1024n` and the expected reason
  `the native store pool exceeds the <N> MiB read limit`. Run `npx vitest run src/engines/kit/storePool.spec.ts`;
  expected FAIL (the code still says 1024). Commit the red test.
- [ ] **Step 2: Set `MAX_POOL_BYTES` to `<N> * 1024 * 1024`**; its comment drops "provisional" and names the rule, the
  slowest platform's worst warm (b) and (c), the worst cold Linux sample, the worst (d) peak RSS, and the bench that
  reproduces them (#5291). Run; expected PASS. Commit.

If T6 picks 1024 MiB, the value does not change: Step 1 has no red test and the comment change is one commit.

---

## Open questions (answered by Leader02, issuecomment on #5291: both accepted as proposed)

1. **A column declared REAL cannot be guarded.** Measured on Node 24.22.2: `typeof` and `octet_length` on a REAL-affinity
   column load its value whole (SQLite reads it, then applies REAL affinity, so the column read gets no skip flag). That
   covers Hermes's own `started_at REAL` and any selected column a hostile store declares REAL. On the shipped Node the
   value limit fails such a read as `transient` (held); on a binding without `limits` (`engines` allows Node 22.15) or
   the `sqlite3` CLI, such a value is loaded, bounded only by the ceiling. This contradicts "the guards alone bound it"
   in the decisions. Proposed: accept; no guard on `started_at` (it would load anyway); the PR states the residual.
2. **Linux cold samples are cold in the VM only.** Dropping the Podman machine's page cache does not drop the Mac's own
   cache of the VM disk image (applehv), so a "cold" sample may be served from the Mac's memory. Proposed: accept; T6
   records the VM's `Cached:` before and after each drop and cold against warm times, and the PR says so.

## Verification

Testers on the final head (phases.md phase 4), in these groups:

1. **Local gates (macOS, its own group):** `python3 scripts/local-checks.py --list` gives `cli-core` and `cli-resume`
   for these paths. `cd cli && npm run test:core` and `npm run test:resume`; receipts in the PR body.
2. **macOS (Mac Studio):**
   - `npm run typecheck`, and the touched specs: `npx vitest run src/lib/sqliteRead.spec.ts src/lib/sqliteThread.spec.ts src/engines/kit/storePool.spec.ts src/engines/hermes/contract.spec.ts src/hookServer.hermes.spec.ts src/hookServer.spec.ts src/engines/identities.hermes.spec.ts src/engines/hermes/reader.spec.ts src/lib/sessionRepair.spec.ts src/lib/sessionRepair.bounds.spec.ts`.
   - The Hermes admission end to end on the real daemon, whose bundle carries the reader the read threads run:
     `npx vitest run --config vitest.e2e.config.ts e2e/hermesAdmission.e2e.ts` (private daemon, home, tmux and Hermes
     home; no account). Expected: pass.
   - The bench at the chosen ceiling `<N>`: `run b <N>`, `run c <N>`, `run d <N>`. Numbers in the PR.
3. **Linux (Podman machine on the Mac Studio):** in a container set up as in T6, the touched specs (as above), then
   the bench at `<N>`: warm b, c, d and cold b, c. Failures that also fail at the base (`origin/main`) are named as
   pre-existing, not fixed here.
4. **Windows (Dell, leader's go, one tester at a time):** the touched specs, compared against the base the same way,
   then the bench at `<N>`: warm b, c, d.
5. **GitHub:** the core's reader changes for every store engine (opencode, kilo, Devin, OpenClaw, Hermes), a
   user-facing flow beyond the e2e files this PR changes: one run of **Actions → CLI end to end → Run workflow** on the
   branch. Link in the PR.

No check needs the user, a real Hermes or an account. No production backend is touched.

The PR body: the platforms (macOS, Windows, Linux); the red-then-green commits; the bench tables with the command that
reproduces them (`cli/scripts/benchmark-hermes-store-pool.ts`); that cold reads were not forced on macOS and Windows,
and that on Linux the VM's page cache was dropped while the Mac may still hold the VM disk's blocks; the residual bound
(a key the seek compares loads whole: case (d)'s peak per read, two reads at once on two read threads); that a column
the store declares REAL is held by the value limit, not a guard, and is loaded on a binding without `limits` or the CLI;
credit to #5216 (Tonbaumeister), which this PR closes in favour of its own.
