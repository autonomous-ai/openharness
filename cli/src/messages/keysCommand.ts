/**
 * `harness keys`: a harness that leads a tab presses keys in a harness of the account that leads none, on this computer
 * or another of the person's own (docs/plans/2026-12-08-leader-sends-keys-design.md,
 * docs/plans/2026-12-10-account-agent-messages-design.md). Run in the leader's own pane, as `harness send` is: the pane
 * says who is sending, and the daemon that made it judges the command.
 */
import { paneCommand, type PaneCommandDeps } from './command.js'
import { KEYS_LIMITS, KEYS_LIST, KEYS_TIMES } from './keys.js'
import { MessageError } from './model.js'

export const KEYS_USAGE = `harness keys — press keys in a harness's pane, as a tab's leader

  harness keys <teammate> <key> [<key>...]   press them in order

Keys: ${KEYS_LIST}, in any case; at most ${KEYS_LIMITS.perCommand}, one digit.
Only a harness that leads a tab, into one that leads none, on your own computers. Words go with harness send.
Use --json for structured output.`

export interface KeysArgs { name: string; keys: string[]; json: boolean }

/** The keys pass through as typed: the daemon judges them (messages/keys.ts `checkKeys`), so a refused key is counted on
 *  the sending computer, the one place a command is counted. A line with no teammate or no key is no command: refused
 *  here, with the usage, and counted nowhere. */
export function parseKeysArgs(argv: readonly string[]): KeysArgs {
  let json = false
  const words: string[] = []
  for (const value of argv) {
    if (value === '--json') json = true
    else if (value.startsWith('-')) throw new MessageError('USAGE', KEYS_USAGE)
    else words.push(value)
  }
  const [name, ...keys] = words
  if (!name || !keys.length) throw new MessageError('USAGE', KEYS_USAGE)
  return { name, keys, json }
}

export function keysCommand(argv: readonly string[], deps: PaneCommandDeps = {}): Promise<number> {
  return paneCommand(argv, deps, {
    name: 'keys',
    parse: parseKeysArgs,
    payload: (args, pane) => ({ action: 'keys', pane, to: args.name, keys: args.keys }),
    print: () => 'sent',
    // Past the daemon's own time for a command: never the generic timeout while a press may still happen.
    timeoutMs: KEYS_TIMES.wait,
  })
}
