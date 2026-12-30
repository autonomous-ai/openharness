/**
 * "Your own model" (devices/harness-pro/docs/chief.md, "Your own model"): the address, the model and the key the person chose for one of
 * Chief's minds, set once for every computer of theirs.
 *
 * Kept in `own-model.json` in Chief's folder of the account signed in here, its owner's alone: 0600, and on Windows the profile's ACL, as
 * every private state file (lib/secureState.ts). Never in the book, a log, a trace or an argument. It goes to the account's other computers
 * in Chief's sealed exchange, in a field of its own (share.ts), and the newest version of each mind stands everywhere: the higher count, and
 * between equal counts the higher computer id, so every computer ends on the same one. A mind taken back to ours is kept as `gone`, so
 * that it is taken back everywhere.
 */
import { join } from 'node:path'
import { atomicWriteFile, jsonObject, readState } from '../../lib/secureState.js'

export const MINDS = ['talk', 'ideas', 'think'] as const
export type Mind = typeof MINDS[number]

/** Which setting of a mind is the newer: [n] counts up with each change, [by] is the computer that made it. */
export interface Version { n: number; by: string }
/** Where a mind of theirs is: an address that speaks Anthropic's format, the model's name there, and its key, where it is known. */
export interface Chosen { url: string; model: string; key?: string }
export type OwnMind = Version & (Chosen | { gone: true })
export type OwnModels = Partial<Record<Mind, OwnMind>>

export const OWN_FILE = 'own-model.json'
const ID = /^[A-Za-z0-9_-]{1,64}$/
const MODEL = /^[A-Za-z0-9][\w.:/@-]{0,99}$/
/** What goes into a header and onto the helper's one line: printable ASCII with no space, so no quote, backslash or line break
 *  can end either early. */
const KEY = /^[\x21-\x7e]{8,512}$/
const KEY_BAD = /["'\\`]/
const LOOPBACK = new Set(['127.0.0.1', '[::1]', 'localhost'])

/** The address as it is used, or undefined: https, or plain http only to this computer itself, with no name or password in it. */
export function addressOf(url: unknown): string | undefined {
  if (typeof url !== 'string' || url.length > 300) return undefined
  try {
    const { protocol, hostname, username, password, search, hash } = new URL(url)
    if (username || password || search || hash) return undefined
    return protocol === 'https:' || (protocol === 'http:' && LOOPBACK.has(hostname)) ? url.replace(/\/+$/, '') : undefined
  } catch { return undefined }
}

export const isKey = (key: unknown): key is string => typeof key === 'string' && KEY.test(key) && !KEY_BAD.test(key)
export const isModel = (model: unknown): model is string => typeof model === 'string' && MODEL.test(model)

/** Whether [a] is newer than [b]. */
export const isNewer = (a: Version, b: Version | undefined): boolean => !b || a.n > b.n || (a.n === b.n && a.by > b.by)

/** What is right of what another computer, or this file, says. A mind that is not right is left out: what is here stays. */
export function ownIn(value: unknown): OwnModels {
  const found: OwnModels = {}
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return found
  for (const mind of MINDS) {
    const one = (value as Record<string, unknown>)[mind]
    if (typeof one !== 'object' || one === null) continue
    const { n, by, gone, url, model, key } = one as Record<string, unknown>
    if (!Number.isSafeInteger(n) || (n as number) < 1 || typeof by !== 'string' || !ID.test(by)) continue
    const version = { n: n as number, by }
    if (gone === true) { found[mind] = { ...version, gone: true }; continue }
    const address = addressOf(url)
    if (!address || !isModel(model) || (key !== undefined && !isKey(key))) continue
    found[mind] = { ...version, url: address, model, ...(key !== undefined && { key }) }
  }
  return found
}

/** This computer's, as the file has it now. One that cannot be read is none: each mind is ours until it is set again. */
export function readOwn(folder: string): OwnModels {
  const read = readState(join(folder, OWN_FILE), 'trust', jsonObject)
  return read.state === 'ok' ? ownIn(read.value) : {}
}

/** The minds that [there] has newer than [here]. */
export const newerOwn = (here: OwnModels, there: OwnModels): Mind[] => MINDS.filter((mind) => { const one = there[mind]; return one && isNewer(one, here[mind]) })

/** Takes what is newer in [there], and writes it. Gives the minds that changed. */
export function takeOwn(folder: string, there: OwnModels): Mind[] {
  const here = readOwn(folder), changed = newerOwn(here, there)
  if (changed.length) atomicWriteFile(join(folder, OWN_FILE), JSON.stringify({ ...here, ...Object.fromEntries(changed.map((mind) => [mind, there[mind]])) }), 'trust')
  return changed
}

/**
 * The person set [mind] at this computer ([me]): to their own, or back to ours with null. A key that is not given stays only where the
 * address is the same: a new address asks for the key again, and the old one never goes to it.
 */
export function setOwn(folder: string, me: string, mind: Mind, chosen: Chosen | null): OwnMind {
  const here = readOwn(folder), was = here[mind], n = Math.max(0, ...MINDS.map((one) => here[one]?.n ?? 0)) + 1
  const kept = chosen && chosen.key === undefined && was && !('gone' in was) && was.url === chosen.url ? was.key : undefined
  const one: OwnMind = chosen ? { n, by: me, url: chosen.url, model: chosen.model, ...((chosen.key ?? kept) !== undefined && { key: chosen.key ?? kept }) } : { n, by: me, gone: true }
  atomicWriteFile(join(folder, OWN_FILE), JSON.stringify({ ...here, [mind]: one }), 'trust')
  return one
}

/** A mind of theirs as it is used here, or undefined where it is ours. */
export function chosenOf(models: OwnModels, mind: Mind): Chosen | undefined {
  const one = models[mind]
  return one && !('gone' in one) ? { url: one.url, model: one.model, ...(one.key !== undefined && { key: one.key }) } : undefined
}

/** How a mind's own model did at its last call on this computer, for Harness Device: "Model not responding", "API key rejected". None
 *  where it answered, or nothing was asked yet. */
export type OwnState = 'down' | 'key'
export type Heard = OwnState | 'took'
export const STATE_FILE = 'own-model-state.json'
const STATES: readonly string[] = ['down', 'key'] satisfies OwnState[]

export function readOwnState(folder: string): Partial<Record<Mind, OwnState>> {
  const read = readState(join(folder, STATE_FILE), 'cache', jsonObject)
  if (read.state !== 'ok') return {}
  const value = read.value as Record<string, unknown>
  return Object.fromEntries(MINDS.flatMap((mind) => (STATES.includes(value[mind] as string) ? [[mind, value[mind] as OwnState]] : [])))
}

/** Kept as Chief hears it: nothing as it starts, and the file written only where a mind's state changes, not at each call. */
export function openOwnState(folder: string, log: (line: string) => void = () => {}): { heard(mind: Mind, how: Heard): void } {
  const states: Partial<Record<Mind, OwnState>> = {}
  // Not kept is only not shown: the call it came of goes on.
  const write = (): void => { try { atomicWriteFile(join(folder, STATE_FILE), JSON.stringify(states), 'cache') } catch (error) { log(`own model: its state was not kept (${error instanceof Error ? error.name : 'unknown'})`) } }
  write()
  return {
    heard(mind, how) {
      if ((how === 'took' ? undefined : how) === states[mind]) return
      if (how === 'took') delete states[mind]
      else states[mind] = how
      write()
    },
  }
}
