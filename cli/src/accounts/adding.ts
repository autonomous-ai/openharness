/**
 * The accounts that are being added (lib/addingAccount.ts): when a folder that `Add account` made, and nobody signed in
 * to, is taken away again (#5798). As its sign-in's process ends, when the person left it. Else 5 minutes after one that
 * came to nothing, as `Try again` needs its folder, or after no sign-in was seen, as when Harness was closed in the middle
 * of it. What stays then, for whatever reason (folders.ts), is asked for again every 5 minutes, and so is one refused as
 * another's login whose folder could not go yet (services/accounts.ts, #6033). With no account being added there is no timer.
 */
import { onSignInOver } from '../lib/addingAccount.js'
import { errorKind } from '../lib/log.js'
import type { CoreDoor } from './coreDoor.js'
import type { Account } from './types.js'

export const AGAIN_MS = 5 * 60_000

export interface AddingDeps {
  /** Those that are being added now. */
  accounts(): readonly Account[]
  door: Pick<CoreDoor, 'signInStands'>
  take(id: string): Promise<void>
  /** Somebody signed in to it. */
  keep(id: string): Promise<void>
  log(line: string): void
}

/** `look`: goes through them now, and again when one is due. [begun]: that one was just asked for, so its time starts anew. */
export function createAdding({ accounts, door, take, keep, log }: AddingDeps): { look(begun?: string): Promise<void> } {
  /** Since when no sign-in into it runs, by account. */
  const quiet = new Map<string, number>()
  let timer: NodeJS.Timeout | undefined
  let last: Promise<void> = Promise.resolve()

  async function one({ id }: Account): Promise<void> {
    const stands = await door.signInStands(id)
    if (stands === 'running') quiet.delete(id)
    else if (stands === 'done') await keep(id)
    else {
      const since = quiet.get(id) ?? performance.now()
      quiet.set(id, since)
      if (stands === 'left' || performance.now() - since >= AGAIN_MS) await take(id)
    }
  }

  async function pass(): Promise<void> {
    clearTimeout(timer)
    for (const account of accounts()) await one(account).catch((error) => { log(`being added, not looked at · ${errorKind(error)}`) })
    const left = new Set(accounts().map(({ id }) => id))
    for (const id of quiet.keys()) if (!left.has(id)) quiet.delete(id)
    if (!left.size) return
    timer = setTimeout(() => { void look() }, AGAIN_MS)
    timer.unref()
  }

  const look = (begun?: string): Promise<void> => {
    if (begun) quiet.delete(begun)
    return last = last.then(pass)
  }
  onSignInOver(() => { void look() })
  return { look }
}
