/**
 * An account that is being added: `Add account` made its folder, and nobody has signed in there yet (#5798). What a
 * sign-in (lib/engineSignIn.ts) and the accounts (accounts/adding.ts) share of it: they run in one process, the edge host,
 * or on Windows the core's.
 */
import { rmSync } from 'node:fs'
import { join } from 'node:path'

/** The mark: an empty file in the folder, so that a sign-in that ends well takes it off at once, with nobody to tell. Only
 *  a folder that has it is ever taken away. */
export const ADDING = '.harness-adding'

/** Somebody signed in under [home]: that account stays, whatever is said of its folder later. */
export const isAdded = (home: string): void => rmSync(join(home, ADDING), { force: true })

type SignInOver = (home: string | null, done: boolean, engine: 'claude' | 'codex') => void
const listeners = new Set<SignInOver>()

/** Told when a sign-in of [engine] into the folder `home` is over, its process gone, and when nobody is at one that was. `done`:
 *  it ended signed in. `home` null: System default's, which has no folder of Harness's (#6030). */
export function onSignInOver(listener: SignInOver): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export const signInOver: SignInOver = (home, done, engine) => { for (const listener of listeners) listener(home, done, engine) }

let anothers: ((home: string) => Promise<boolean>) | null = null

/** The accounts' word on a sign-in that ended well into the folder `home`: true when that login is another added account's,
 *  which then takes the folder away (#5899). One at a time: the accounts service's. */
export function whetherAnothers(ask: (home: string) => Promise<boolean>): () => void {
  anothers = ask
  return () => { if (anothers === ask) anothers = null }
}

/** Whether the login now in `home` is another added account's. Null: nobody asks, and the folder is kept at once. */
export const isAnothers = (): ((home: string) => Promise<boolean>) | null => anothers
