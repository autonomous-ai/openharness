/** An engine's id of a call: longer, or none, names no call. */
const CALL_ID_MAX = 128

/**
 * Which asking an approval or a question drawn now is, by the engine's own records (facets/live.ts `asking`): its turn,
 * and the last call settled in it. An answer, yes or no, settles its call before the engine asks again, so the same words asked again
 * are another asking, while a reader started again, which reads the turn from its start, says the same.
 *
 * Not told where the records do not say, and it then counts as a new one (lib/questionController.ts):
 * - before a turn's start is read, or when its opening record says no time;
 * - past a record that is cut, or a call or result with no id: it may be the one that settled;
 * - while two calls are open, or one that can ask more than once: an answer settles nothing before the next is asked;
 * - in a turn a subagent worked in, where its dialog, drawn in its lead's pane, doesn't say whose it is (Codex): its calls
 *   settle in a transcript of its own.
 */
export class TurnAsking {
  private openedAt: number | undefined
  private settled = ''
  /** The calls open, and whether each asks once at most. */
  private readonly open = new Map<string, boolean>()
  private told = false

  /** A turn opened, its record written at [at]; [subagents]: one launched before it may still work. */
  opened(at: number | undefined, subagents = false): void {
    this.openedAt = at
    this.settled = ''
    this.open.clear()
    this.told = at !== undefined && !subagents
  }

  started(id: string, asksOnce = true): void {
    if (this.named(id)) this.open.set(id, asksOnce)
  }

  ended(id: string): void {
    if (!this.named(id)) return
    this.open.delete(id)
    this.settled = id
  }

  /** What was read says no more which asking it is, until the next turn. */
  doubt(): void { this.told = false }

  get value(): string | undefined {
    return !this.told || this.open.size > 1 || [...this.open.values()].includes(false) ? undefined : `${this.openedAt}|${this.settled}`
  }

  /** The call open now, by its id: what is drawn now asks for it. Absent where `value` is, and with none open. */
  get call(): string | undefined {
    return this.value === undefined ? undefined : [...this.open.keys()][0]
  }

  private named(id: string): boolean {
    if (id && id.length <= CALL_ID_MAX) return true
    this.doubt()
    return false
  }
}
