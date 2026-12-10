/**
 * How the environment's variables become `env` (./env.ts): one small function per variable.
 *
 * The schema was zod's. Every process loads env.ts at start, harnessd's master and each service in its
 * own process among them, and zod with a schema of a hundred variables cost each of them 15 to 19 MiB
 * resident, against 3 for the master's own code (measured 2026-10-05). These are the few kinds of
 * variable the schema had, with zod's meaning: a default stands in only for a variable that is unset (an
 * empty one is kept), and a value that cannot be what its variable must be is an issue, reported with
 * every other before the process exits.
 */
import * as platformPath from 'node:path'
import { LocalPathRefused, refusedPath } from './localPath.js'
import type { PlatformPath } from 'node:path'
import { accountHome } from '../lib/accountHome.js'

/** Why a variable's value cannot be used; collected per variable, as zod's `fieldErrors` were. */
export class EnvIssue extends Error {}

/** One variable: its value from the environment (undefined when unset) to what `env` holds. */
export type EnvField<T> = (raw: string | undefined) => T

/** A string, [fallback] when unset. */
export const text = (fallback: string): EnvField<string> => (raw) => raw ?? fallback
/** A string, or undefined when unset. */
export const maybe: EnvField<string | undefined> = (raw) => raw
/** A number (`Number`, so not a number is NaN, as before), [fallback] when unset. */
export const number = (fallback: string): EnvField<number> => (raw) => Number(raw ?? fallback)
/** A number, or undefined when unset. */
export const maybeNumber: EnvField<number | undefined> = (raw) => raw === undefined ? undefined : Number(raw)
/** True only for `true`, [fallback] when unset. */
export const flag = (fallback: 'true' | 'false'): EnvField<boolean> => (raw) => (raw ?? fallback) === 'true'
/** True for anything but `false`: on unless turned off. */
export const unlessFalse: EnvField<boolean> = (raw) => raw !== 'false'
/** One of [values], [fallback] when unset; anything else is an issue. */
export function oneOf<const T extends string>(values: readonly T[], fallback: T): EnvField<T> {
  return (raw) => {
    const value = raw ?? fallback
    if (!(values as readonly string[]).includes(value)) {
      throw new EnvIssue(`Invalid option: expected one of ${values.map((one) => JSON.stringify(one)).join('|')}`)
    }
    return value as T
  }
}
/** A string that matches [pattern], or undefined: unset, or a value that does not. */
export const matching = (pattern: RegExp): EnvField<string | undefined> => (raw) => raw !== undefined && pattern.test(raw) ? raw : undefined
/** A URL [accept] takes, trimmed, or undefined: unset, not a URL, or one it refuses. */
export const url = (accept: (url: URL) => boolean): EnvField<string | undefined> => (raw) => {
  if (raw === undefined) return undefined
  const value = raw.trim()
  try { return accept(new URL(value)) ? value : undefined } catch { return undefined }
}

// A relative Harness folder or file override resolved against a different folder in each process: the master
// against the folder it was started from, the core after `enterHome` against the home, the CLI against the shell's
// folder. A relative env file could fail every core start, a relative data folder split the pid file, lock, socket
// and log in two. So it is relative to the home in every process, as a service started in the home already read
// it, and none is refused (harness-pm, 2026-11-21: no refusal; home in every process).

/** An absolute value exactly as written: the daemon's socket folder is a hash of the data folder's text
 *  (lib/localSocket.ts), and Desktop and the Store's clients keep it as given. Any other is resolved against the home
 *  (the folder enterHome enters), never the current folder or drive: a relative one is under the home, and on Windows a
 *  root-relative one (`\data`) is on the home's drive. On Windows a value off this computer or drive-relative
 *  (`C:data`) is refused (./localPath.ts): settings are checked by name at the start, so this only backs that up. '' stays ''. Read by [p], the
 *  path module of a caller that builds another platform's paths: by the host's own, forbiddenDirs' posix '/tmp/c' was
 *  'C:\tmp\c' on both Windows runners (windows.yml run 44827687986). */
export function homePath(value: string, home: string = accountHome(), p: PlatformPath = platformPath): string {
  if (!value) return value
  if (p.sep === '\\' && refusedPath(value, 'win32')) throw new LocalPathRefused('A Harness path setting')
  return p.isAbsolute(value) && !(p.sep === '\\' && /^[\\/](?![\\/])/.test(value)) ? value : p.resolve(home, value)
}

/** A Harness folder or file override: unset or '' → [fallback], so no override can make the home itself the folder;
 *  else homePath(raw). */
export const homeRelative = (fallback: string): EnvField<string> => (raw) => raw ? homePath(raw) : fallback

/** HARNESS_ENV_FILE, else DOTENV_CONFIG_PATH, trimmed, through homePath; null when neither is set. A value Windows
 *  would take off this computer is refused by its name (./localPath.ts). */
export function envFilePath(env: NodeJS.ProcessEnv, home?: string, platform: NodeJS.Platform = process.platform): string | null {
  const name = env.HARNESS_ENV_FILE?.trim() ? 'HARNESS_ENV_FILE' : 'DOTENV_CONFIG_PATH'
  const file = env[name]?.trim()
  if (!file) return null
  if (refusedPath(file, platform)) throw new LocalPathRefused(name)
  return homePath(file, home)
}

export type EnvOf<F extends Record<string, EnvField<unknown>>> = { [K in keyof F]: ReturnType<F[K]> }

/** [source] read through [fields]: every variable's value, or the issues, by variable, if any has one. */
export function parseEnv<F extends Record<string, EnvField<unknown>>>(fields: F, source: NodeJS.ProcessEnv):
  { ok: true; data: EnvOf<F> } | { ok: false; issues: Record<string, string[]> } {
  const data: Record<string, unknown> = {}
  const issues: Record<string, string[]> = {}
  for (const [name, field] of Object.entries(fields)) {
    try {
      data[name] = field(source[name])
    } catch (error) {
      if (!(error instanceof EnvIssue)) throw error
      issues[name] = [error.message]
    }
  }
  return Object.keys(issues).length ? { ok: false, issues } : { ok: true, data: data as EnvOf<F> }
}
