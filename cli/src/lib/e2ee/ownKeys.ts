/**
 * What this computer keeps of its own key from one sign-in by hand to the next: which sign-in the key was last settled
 * under, and the keys it had before that a list still names. A key taken in place of another waits here until the other is
 * off that list, however often the computer restarts meanwhile. Public keys alone; one process writes it (gateway/start.ts).
 */
import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { env } from '../../config/env.js'
import { errorKind } from '../log.js'
import { atomicWriteJson, jsonObject, requireState, StateFileUnreadable, type TrustFile } from '../secureState.js'

/** A key this computer had, and the account whose list named it. */
export interface FormerOwnKey { pub: string; acct: string }

interface OwnKeysFile {
  /** The `signInEpoch` this computer's key was last settled under; absent before there was one. */
  signIn?: string
  former: FormerOwnKey[]
}

const ownKeysFile = (): string => join(env.ADAPTER_DATA_DIR, 'e2e', 'own-keys.json')
/** Each takes a sign-in by hand; the oldest goes first. */
export const FORMER_OWN_KEYS = 32

const isFormer = (v: unknown): v is FormerOwnKey =>
  !!v && typeof v === 'object' && typeof (v as FormerOwnKey).pub === 'string' && typeof (v as FormerOwnKey).acct === 'string'

export function ownKeyFiles(): TrustFile[] {
  return [{ file: ownKeysFile(), parse: jsonObject }]
}

export class OwnKeysStore {
  private held: OwnKeysFile = { former: [] }
  /** Why it could not be read. No key is taken in place of another then, and the file is never written over. */
  private unread: StateFileUnreadable | null = null

  constructor(private readonly file = ownKeysFile()) { this.read() }

  /** Whether what this computer keeps could be read; one that could not is read again. */
  readable(): boolean {
    if (this.unread) this.read()
    return !this.unread
  }

  private read(): void {
    try {
      const raw = requireState(this.file, jsonObject) ?? {}
      this.held = {
        ...(typeof raw.signIn === 'string' && raw.signIn ? { signIn: raw.signIn } : {}),
        former: Array.isArray(raw.former) ? raw.former.filter(isFormer).map(({ pub, acct }) => ({ pub, acct })) : [],
      }
      this.unread = null
    } catch (err) {
      if (!(err instanceof StateFileUnreadable)) throw err
      this.unread = err
    }
  }

  signIn(): string | undefined { return this.held.signIn }
  /** Throws StateFileUnreadable: a key that may be this computer's own is not one of another. */
  former(): readonly FormerOwnKey[] {
    if (!this.readable()) throw this.unread!
    return this.held.former
  }
  isFormer(pub: string): boolean { return this.held.former.some((k) => k.pub === pub) }

  /** This computer's key stands on the list, under the sign-in `epoch`. */
  settled(epoch: string): void {
    if (this.held.signIn !== epoch) this.write({ ...this.held, signIn: epoch })
  }

  /** Another key takes the place of `pub`, which the lists of `accts` name, under the sign-in `epoch`: written before the
   *  key itself goes. */
  replacing(pub: string, accts: readonly string[], epoch: string): void {
    this.write({ signIn: epoch, former: [...this.held.former, ...accts.map((acct) => ({ pub, acct }))].slice(-FORMER_OWN_KEYS) })
  }

  /** `key` is off the list that named it. */
  off(key: FormerOwnKey): void {
    this.write({ ...this.held, former: this.held.former.filter((k) => k.pub !== key.pub || k.acct !== key.acct) })
  }

  /** The sign-in `epoch` is over: it counts at once, noted or not, so that nothing waits on the note. */
  ended(epoch: string): void {
    try { this.settled(epoch) } catch (err) {
      this.held = { ...this.held, signIn: epoch }
      console.warn(`[devlog] the end of this sign-in could not be noted: ${errorKind(err)}`)
    }
  }

  /** `pub` is this computer's key after all: none was taken in its place. */
  keeps(pub: string): void {
    if (this.isFormer(pub)) this.write({ ...this.held, former: this.held.former.filter((k) => k.pub !== pub) })
  }

  private write(next: OwnKeysFile): void {
    if (this.unread) return
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 })
    atomicWriteJson(this.file, next, 'trust')
    this.held = next
  }
}
