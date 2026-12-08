/**
 * `harness keys`: the tab's leader presses keys in a teammate's pane, on this computer or another of the person's own
 * (docs/plans/2026-12-08-leader-sends-keys-design.md). Run in the leader's own pane, as `harness send` is: the pane
 * says who is sending, and the daemon that made it judges the command.
 */
import { readFileSync } from 'node:fs'
import { env } from '../config/env.js'
import { readAuthSession } from '../lib/authSession.js'
import { paneOwner, sendPane } from './command.js'
import { KEYS_LIMITS, KEYS_LIST } from './keys.js'
import { MessageError } from './model.js'
import { messagesRpc, type Rpc } from './rpc.js'

export const KEYS_USAGE = `harness keys — press keys in a teammate's pane, as the tab's leader

  harness keys <teammate> <key> [<key>...]   press them in order

Keys: ${KEYS_LIST}, in any case; at most ${KEYS_LIMITS.perCommand}, one digit.
Only the tab's leader, on your own computers. Words go with harness send.
Use --json for structured output.`

export interface KeysArgs { name: string; keys: string[]; json: boolean }

/** The keys pass through as typed: the daemon checks them (messages/keys.ts `checkKeys`), so every refusal is counted
 *  on the sending computer, the one place a command is counted. */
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

export async function keysCommand(argv: readonly string[], deps: {
  rpc?: Rpc
  pane?: string | undefined
  owner?: typeof paneOwner
  out?: (line: string) => void
  err?: (line: string) => void
} = {}): Promise<number> {
  const out = deps.out ?? ((line) => console.log(line))
  const err = deps.err ?? ((line) => console.error(line))
  let args: KeysArgs
  try { args = parseKeysArgs(argv) } catch (error) {
    err((error as Error).message)
    return 2
  }
  const pane = 'pane' in deps ? deps.pane : sendPane(process.env)
  if (!pane) {
    err('Run harness keys from a harness pane: it says who is sending.')
    return 1
  }
  const owner = (deps.owner ?? paneOwner)(pane)
  let machineId = readAuthSession()?.machineId ?? env.ADAPTER_COMPUTER_ID ?? ''
  if (!machineId) try { machineId = readFileSync(env.ADAPTER_COMPUTER_ID_FILE, 'utf8').trim() } catch { /* asked below */ }
  try {
    const reply = await (deps.rpc ?? messagesRpc)({ port: owner?.port ?? env.PORT, dataDir: owner?.dataDir ?? env.ADAPTER_DATA_DIR, machineId },
      { action: 'keys', pane, to: args.name, keys: args.keys }, 30_000)
    out(args.json ? JSON.stringify(reply, null, 2) : 'sent')
    return 0
  } catch (error) {
    if (args.json) out(JSON.stringify({ error: error instanceof MessageError ? error.code : 'FAILED', detail: (error as Error).message }))
    else err((error as Error).message)
    return 1
  }
}
