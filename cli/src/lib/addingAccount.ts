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

const listeners = new Set<(home: string) => void>()

/** Told when a sign-in into the folder `home` is over, its process gone, and when nobody is at one that was. */
export function onSignInOver(listener: (home: string) => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export const signInOver = (home: string): void => { for (const listener of listeners) listener(home) }
