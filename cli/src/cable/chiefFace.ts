/**
 * Whether a round dial here shows Chief's face (devices/harness-pro/docs/chief.md, "On the round dial"). It has another one, which it would lose to a
 * dead light. So Chief comes there once his model has answered, and stays through a restart, a lost network and a model that is slow. He goes as that
 * account is signed out here, and with a model that refuses him as Harness starts. In the middle of a run a refusal changes nothing.
 */
import { atomicWriteJson, jsonObject, readState } from '../lib/secureState.js'

export const CHIEF_FACE_FILE = 'chief-face.json'
/** So many accounts are kept, the last ones. */
const ACCOUNTS_MAX = 8

interface Kept { account: string; refused?: true }

export interface ChiefFace {
  isSignedIn(): boolean
  isShown(): boolean
  /** His model answered. */
  came(): void
  /** It refused him: what cannot be reached, or is slow, has not. */
  refused(): void
}

/** [account]: what tells the one signed in here from another, no name and no address; null with nobody. */
export function chiefFace(file: string, account: () => string | null): ChiefFace {
  /** Those whose Chief came since Harness started. */
  const here = new Set<string>()
  const read = (): Kept[] => {
    const kept = readState(file, 'cache', (text) => {
      const { accounts } = jsonObject(text)
      return Array.isArray(accounts) ? accounts.filter((one): one is Kept => typeof (one as Kept | null)?.account === 'string') : []
    })
    return kept.state === 'ok' ? kept.value : []
  }
  const keep = (mine: string, isRefused: boolean): void => {
    const all = read(), was = all.find((one) => one.account === mine)
    if (was && (was.refused === true) === isRefused) return
    atomicWriteJson(file, { accounts: [...all.filter((one) => one !== was), { account: mine, ...(isRefused && { refused: true }) }].slice(-ACCOUNTS_MAX) }, 'cache')
  }
  return {
    isSignedIn: () => account() !== null,
    isShown() {
      const mine = account()
      return mine !== null && (here.has(mine) || read().some((one) => one.account === mine && !one.refused))
    },
    came() {
      const mine = account()
      if (mine === null) return
      here.add(mine)
      keep(mine, false)
    },
    refused() {
      const mine = account()
      if (mine !== null) keep(mine, true)
    },
  }
}
