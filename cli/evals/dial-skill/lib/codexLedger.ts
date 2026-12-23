/** One `codex exec`, written to its variant's execs.jsonl before it starts. `login_retry`: it runs a case or a probe once more
 *  after its login was rejected (run-eval.mjs), in the room beyond the cap. */
export interface ExecLine {
  kind: 'probe' | 'case'
  case: string | null
  rep: number | null
  turn: 1 | 2
  condition: string
  at: string
  login_retry?: true
  stub?: true
}

/** A row or an error row, as far as resuming reads it. */
export type Row = { prompt_id?: string; rep?: number; failure_class?: string; unstarted?: boolean; meta?: Record<string, unknown> }

const NONE_LEFT = 'exec cap: no Codex run is left'
/** The room beyond the cap holds one case run once more, both its turns, under any cap: the climb's cap of a chunk of one
 *  two-turn case is 3, and a tenth of it, rounded up, is one run. */
const ROOM_MIN = 2

/** Keeps a flow under its cap of Codex runs, whoever else runs it. A run is written before it starts, so one whose runner died
 *  is counted, and what is counted is what is written. A run once more after a rejected login is counted apart, in room of its
 *  own beyond the cap, which no other run takes: the climb's cap of a chunk holds the chunk's runs and no more (lib/climbPlan.ts
 *  execCapOf), so one that took of it would stop the pass at a later case, a stop that needs a person (#5468). */
export class Ledger {
  readonly #read: () => string[]
  readonly #cap: number
  readonly #append: (line: string) => void

  /** `read` gives every variant's execs.jsonl as it is, and `append` gets a whole line, its newline with it. */
  constructor(read: () => string[], cap: number, append: (line: string) => void) {
    this.#read = read
    this.#cap = cap
    this.#append = append
  }

  /** The runs the cap counts. */
  get used(): number { return usedExecs(this.#read()) }

  /** The runs once more after a rejected login, which the room beyond the cap counts. */
  get retried(): number { return linesOf(this.#read()).filter(isRetry).length }

  /** A tenth of the cap, rounded up, and ROOM_MIN at least. */
  get room(): number { return Math.max(ROOM_MIN, Math.ceil(this.#cap / 10)) }

  /** Whether `turns` runs fit: a run once more's in the room, any other's under the cap. */
  mayStart(turns: number, retry = false): boolean { return turns <= this.#left(this.#read(), retry) }

  take(line: ExecLine): void {
    const retry = line.login_retry === true
    const texts = this.#read()
    if (this.#left(texts, retry) <= 0) throw new Error(NONE_LEFT)
    // A line that was written in part is no part of this one.
    const apart = texts.some((text) => text !== '' && !text.endsWith('\n')) ? '\n' : ''
    this.#append(`${apart}${JSON.stringify(line)}\n`)
    // The line reserves the run. Of two runners that were left one, the last to write sees both lines, and starts nothing.
    if (this.#left(this.#read(), retry) < 0) throw new Error(NONE_LEFT)
  }

  #left(texts: string[], retry: boolean): number {
    return retry ? this.room - linesOf(texts).filter(isRetry).length : this.#cap - usedExecs(texts)
  }
}

/** The runs the cap counts in every variant's execs.jsonl: all but those once more after a rejected login. A torn or unreadable
 *  line was written for a run as any other was, and is one of them. */
export function usedExecs(texts: string[]): number {
  return linesOf(texts).filter((line) => !isRetry(line)).length
}

function linesOf(texts: string[]): string[] {
  return texts.flatMap((text) => text.split('\n')).filter((line) => line.trim() !== '')
}

/** Whether a whole line says it is a run once more after a rejected login. */
function isRetry(line: string): boolean {
  if (!line.includes('"login_retry"')) return false
  try {
    return (JSON.parse(line) as Partial<ExecLine> | null)?.login_retry === true
  } catch {
    return false
  }
}

const keyOf = (id: string, rep: number) => `${id}\0${rep}`
const keysOf = (rows: Row[]) => rows.flatMap(({ prompt_id, rep }) => prompt_id === undefined || rep === undefined ? [] : [keyOf(prompt_id, rep)])

/** Error rows whose case a resume runs again by itself while one is the last of its error rows. A person has one run again
 *  by superseding its row (lib/flow-rows.ts). A run another Codex cut says nothing of the case, and its pass stopped there:
 *  on 2026-12-07 three cases so cut stayed done, and the passes resumed without them. Nor does a run whose login was rejected,
 *  which another Codex on the shared login may have refreshed: its case runs once more in its pass (run-eval.mjs), and a
 *  second rejection pauses the pass. Nor does a run that met a new .auth-* beside the login, likely the refresh of the
 *  account's own Codex, which paused its pass (lib/codexExec.ts). */
const RUN_AGAIN = new Set(['superseded', 'other_codex', 'login_rejected', 'auth_temp'])

/** The cases a resume leaves alone: those with a row and, as nothing is rerun by itself, those with an error row, but one
 *  whose last error row is in RUN_AGAIN. */
export function doneCases(rows: Row[], errors: Row[], rerunFailed: boolean): Set<string> {
  const last = new Map(errors.flatMap((row) => keysOf([row]).map((key) => [key, row.failure_class])))
  return new Set([...keysOf(rows), ...(rerunFailed ? [] : keysOf(errors).filter((key) => !RUN_AGAIN.has(last.get(key) ?? '')))])
}

/** The cases whose runner died: a run of theirs began, and neither a row nor an error row tells how it ended. Of one that was
 *  superseded or cut by another Codex each run has an error row. An error row of a run that never started (`unstarted`, cut
 *  before its exec line, as the wait for another Codex is) tells no run: counted as one, a runner that died in the case's next
 *  run would go untold, and the case would run again by itself. */
export function diedCases(execs: string, rows: Row[], errors: Row[]): { id: string; rep: number }[] {
  const known = doneCases(rows, errors, false)
  const begun = execs.split('\n').flatMap((line) => caseOf(line) ?? [])
  return begun.flatMap(({ id, rep }) => {
    const key = keyOf(id, rep)
    const told = keysOf(errors.filter((row) => !row.unstarted)).filter((one) => one === key).length
    const runs = begun.filter((one) => one.turn === 1 && keyOf(one.id, one.rep) === key).length
    if (known.has(key) || (told > 0 && told >= runs)) return []
    known.add(key)
    return [{ id, rep }]
  })
}

/** The case a line of execs.jsonl was written for, and the turn: null for a probe's, and for one that cannot be read. */
function caseOf(line: string): { id: string; rep: number; turn: unknown } | null {
  let read: unknown
  try { read = JSON.parse(line) } catch { return null }
  const { kind, case: id, rep, turn } = (read ?? {}) as Record<string, unknown>
  return kind === 'case' && typeof id === 'string' && typeof rep === 'number' ? { id, rep, turn } : null
}
