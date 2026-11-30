export type EngineName = 'claude' | 'codex'

const NAMES: Record<EngineName, string> = { claude: 'Claude Code', codex: 'Codex' }

const MINUTE_MS = 60_000
/** Past this, trying again is no longer the advice: a line says how long it has run and the way out. */
const LONG_MS = 10 * MINUTE_MS

/** What a command may be called. These words are shown, logged and recorded, so none is ever made from an argument:
 * that could be a path or an account. */
const WORDS = [
  'plugin marketplace add', 'plugin marketplace remove', 'plugin marketplace list', 'plugin marketplace update',
  'plugin add', 'plugin remove', 'plugin list', 'plugin install', 'plugin uninstall', 'plugin enable', 'plugin disable',
  'plugin update',
  'mcp list', '--version',
]

export function commandWords(args: readonly string[]): string {
  return WORDS.find((words) => words.split(' ').every((word, i) => args[i] === word)) ?? 'command'
}

/** Whole minutes, at least one: a clock set back never shows as less than that. */
function wholeMinutes(ms: number): number {
  return Math.max(1, Math.floor(ms / MINUTE_MS))
}

export function howLong(ms: number): string {
  const minutes = wholeMinutes(ms)
  const hours = Math.floor(minutes / 60)
  if (hours >= 48) return `${Math.floor(hours / 24)} days`
  if (hours > 0) return hours === 1 ? '1 hour' : `${hours} hours`
  return minutes === 1 ? '1 minute' : `${minutes} minutes`
}

export function stillWorking(engine: EngineName, of: { words: string; began: number }, now = Date.now()): string {
  const ran = now - of.began
  return ran > LONG_MS
    ? `${NAMES[engine]} has been working (${of.words}) for ${howLong(ran)}. If it does not end, restart this computer.`
    : `${NAMES[engine]} is still working (${of.words}). Try again in a minute.`
}

export function stillBusy(engine: EngineName, of: { began: number }, now = Date.now()): string {
  const ran = now - of.began
  return ran > LONG_MS
    ? `${NAMES[engine]} has been busy for ${howLong(ran)}. If it does not end, restart this computer.`
    : `${NAMES[engine]} is still working. Try again in a minute.`
}

export function notRecorded(engine: EngineName, code: string): string {
  return `Harness could not write its data folder (${code}), so it did not run ${NAMES[engine]}.`
}

/** A running command as a status lists it. */
export function listed(
  of: { words: string; pid: number | null; began: number }, now = Date.now(),
): { command: string; pid: number | null; minutes: number } {
  return { command: of.words, pid: of.pid, minutes: wholeMinutes(now - of.began) }
}
