/**
 * The answer to `agent_messages { action: 'children' }` as the computer the closing agents run on gives it, and as
 * `harness close` and the apps read and say it (#5704, docs/plans/2026-12-18-close-warns-children-design.md): how many
 * live harnesses those agents started, here and on each other computer of the account. One reader and one wording, so
 * the warning says the same on every device.
 */

/** The most parents one request reads, harnesses it reads as closing with them, ledger lines it reads, other computers it
 *  asks, and ids it asks one of them about. */
export const CHILDREN_PARENTS_MAX = 128, CHILDREN_CLOSING_MAX = 128, CHILDREN_LINES_MAX = 128, CHILDREN_COMPUTERS_MAX = 16,
  CHILDREN_IDS_MAX = 64
/** One other computer's ask; all of them; how long a client waits for the answer; the account's machine list's read.
 *  The asks end within 12 s, so the answer lands inside the clients' 15 s. */
export const CHILDREN_ASK_MS = 4_000, CHILDREN_BUDGET_MS = 12_000, CHILDREN_WAIT_MS = 15_000, MACHINES_WAIT_MS = 3_000

export interface Computer { machineId: string; name: string }
/** [count]: null until the computer is asked. [more]: it has more than CHILDREN_IDS_MAX, of which only those were asked. */
export interface Counted extends Computer { count: number | null; more?: true }
export interface ChildrenAnswer { here: number; away: Counted[]; notAsked: Computer[] }
export interface KeepAnswer { notKept: Computer[] }

/** The ask failed, so nothing was counted: the warning still opens (D7). */
export const UNCHECKED_LINE = 'Could not check what it started.'

const isCount = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 0

function computerOf(value: unknown): Computer | null {
  if (typeof value !== 'object' || value === null) return null
  const { machineId, name } = value as Record<string, unknown>
  return typeof machineId === 'string' && machineId !== '' && typeof name === 'string' ? { machineId, name } : null
}

function countedOf(value: unknown): Counted | null {
  const computer = computerOf(value)
  if (!computer) return null
  const { count, more } = value as Record<string, unknown>
  if ((count !== null && !isCount(count)) || (more !== undefined && more !== true)) return null
  return { ...computer, count, ...(more ? { more } : {}) }
}

/** Each of [value] as [read] reads it; null when it is not a list, or one of it is not read. */
function listOf<T>(value: unknown, read: (item: unknown) => T | null): T[] | null {
  if (!Array.isArray(value)) return null
  const items = value.map(read)
  return items.every((item) => item !== null) ? items as T[] : null
}

/** The answer as the wire carries it; null for anything else, a refusal among them. */
export function childrenAnswerOf(value: Record<string, unknown>): ChildrenAnswer | null {
  const away = listOf(value.away, countedOf), notAsked = listOf(value.notAsked, computerOf)
  return isCount(value.here) && away && notAsked ? { here: value.here, away, notAsked } : null
}

export function keepAnswerOf(value: Record<string, unknown>): KeepAnswer | null {
  const notKept = listOf(value.notKept, computerOf)
  return notKept ? { notKept } : null
}

/** Whether a close warns: a child here, or any other computer the ledger names, whether or not it was counted yet. */
export function hasChildren(answer: ChildrenAnswer): boolean {
  return answer.here > 0 || answer.away.length > 0 || answer.notAsked.length > 0
}

/** The count line. [parents] is the computer the parents run on, whose count is `here` in the answer; [self] is the
 *  computer the person is at, the only one called "here", or null for none (the phone). */
export function childrenLine(answer: ChildrenAnswer, parents: Computer, self: string | null): string {
  const where = (computer: Computer): string => (computer.machineId === self ? 'here' : `on ${computer.name}`)
  const counted = [{ ...parents, count: answer.here }, ...answer.away].filter((c): c is Counted & { count: number } => !!c.count)
  const total = counted.reduce((sum, c) => sum + c.count, 0)
  const harnesses = `${total}${counted.some((c) => c.more) ? '+ harnesses' : total === 1 ? ' harness' : ' harnesses'}`
  const started = counted.length === 0 ? ''
    : counted.length === 1 ? `It started ${harnesses} ${where(counted[0])}.`
      : `It started ${harnesses}: ${counted.map((c) => `${c.count}${c.more ? '+' : ''} ${where(c)}`).join(', ')}.`
  const counting = answer.away.filter((c) => c.count === null)
  if (counting.length) return [started, countingLine(counting, self)].filter(Boolean).join(' ')
  // None counted while a computer did not answer: its harnesses may still run, as its own line says.
  return started || (answer.notAsked.length ? '' : 'Its harnesses have closed.')
}

/** Said while [computers] are counted: [self], the computer the person is at, as "here", as its count says it, and the
 *  others by name after one "on" (never "on A, on B"): "Counting here and on A, B…", as the Desktop says it. */
export function countingLine(computers: readonly Computer[], self: string | null): string {
  const on = computers.filter((c) => c.machineId !== self).map((c) => c.name)
  const here = computers.length > on.length
  return `Counting ${[...(here ? ['here'] : []), ...(on.length ? [`on ${on.join(', ')}`] : [])].join(' and ')}…`
}

export function notAnsweredLine(computer: Computer): string {
  return `${computer.name} did not answer: its harnesses close when it is back, unless you keep them there.`
}
