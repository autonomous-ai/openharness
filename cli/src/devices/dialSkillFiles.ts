// The dial skill's two files in the daemon's data folder, which outlive the devices' process. dial-skill.json says what
// `harness device <engine|vscode|cursor|orca> disable` removed (`removed.orca` is Orca's own plugin), the skills folders
// the command wrote into, the Orca homes its `enable` turned Claude Code's plugin on in (`pluginHomes`), and that an
// `orca enable` (or 0.1.9's connect) set Orca's own plugin up (`orcaConnected`); its one writer is that command, and
// the devices service leaves what it removed alone. dial-setup.json is the devices service's own record of a dial's
// setup: a dial attached here once, another machine of the account showed one (`accountDial`), the CLI versions that last set Claude Code's plugin and Harness's extension in VS
// Code and in Cursor up, the version of Orca's plugin that last set it up or found it removed (`orca`) and the one held
// for asking more access than Harness approves (`orcaHeld`), the skills folders it wrote into, and the Orca homes it
// turned Claude Code's plugin on in (`pluginHomes`), and the CLI version that last set Harness Device's plugin up in
// each Codex home (`codexPlugin`); its one writer is that service. A `disable` finds every folder in both. Each file
// keeps its own list of Orca homes, so neither has a second writer, and a home in either counts as turned on once.
// `harness uninstall` writes both, once no daemon runs (lib/uninstall/dialPlugin.ts).
import { randomUUID } from 'node:crypto'
import { closeSync, fsyncSync, mkdirSync, openSync, readSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { removeQuietly } from '../lib/removePath.js'
import { jsonObject, requireState, StateFileUnreadable } from '../lib/secureState.js'

export type DialEngine = 'claude' | 'codex'

export const DIAL_SKILL_FILE = 'dial-skill.json'
export const DIAL_SETUP_FILE = 'dial-setup.json'
/** Folders an engine's list holds at most: a few homes today, so ten times that still fits. */
export const MAX_HOMES = 64
/** What a day's tally counts of each engine's setup, in the order its line says them. */
export const SETUP_COUNTS = ['set up', 'updated', 'failed', 'left removed'] as const
export type SetupCount = typeof SETUP_COUNTS[number]
/** The dial setup's, where Claude Code's plugin counts too: an update that found it current counts current, so the day
 *  tells a CLI release that moved the plugin from one that did not (#5562). Only that tally has it: no other setup counts
 *  current, and their lines would carry a 0 that measures nothing. */
export const DIAL_SETUP_COUNTS = [...SETUP_COUNTS, 'current'] as const
export type DialSetupCount = typeof DIAL_SETUP_COUNTS[number]

/** dial-skill.json's bound: three full lists of the longest paths, with room for JSON's quotes. Paths whose characters
 *  JSON escapes can outgrow it, and such a file is not written. */
const MAX_FILE_BYTES = 256 * 1024
/** dial-setup.json's bound: it holds four lists (codexPlugin's homes the fourth), about 268 KB at their longest with
 *  the longest versions, past dial-skill.json's. Escaped paths can outgrow it too, and such a file is not written. */
export const MAX_SETUP_BYTES = 320 * 1024
const MAX_PATH_BYTES = 1024
const CONTROL = /\p{Cc}/u
/** A CLI version: a value edited by hand is compared with this CLI's own, so nothing but a version is kept. */
const VERSION = /^[0-9A-Za-z.+-]{1,64}$/
/** codexPlugin's value for a home no version set the plugin up in, whose `plugin add` was left, as it can end at any time,
 *  or whose undo failed: a `disable` and the uninstall look there too. No CLI has this version. */
export const CODEX_NOT_SET_UP = '0.0.0'

export interface DialSkillHomes { claude: string[]; codex: string[] }

/** What `harness device <engine|vscode|cursor|orca> disable` removed; a key is absent when it removed nothing. */
export interface DialRemoved { claude?: true; codex?: true; vscode?: true; cursor?: true; orca?: true }

/** [accountDial]: another machine of the account showed a dial, so Claude Code and Codex are set up here as for a dial
 *  attached here; nothing clears it. [orca]: the version of Orca's plugin that last set it up or found it removed;
 *  [orcaHeld]: the one held for asking more access. [pluginHomes]: the Orca homes the devices turned Claude Code's plugin on in, by real path.
 *  [codexPlugin]: a Codex home's real path to the CLI version that last set Harness Device's plugin up there, or to
 *  CODEX_NOT_SET_UP; absent when empty. */
export interface DialSetupRecord { dial: boolean; accountDial?: true; plugin?: string; vscode?: string; cursor?: string; orca?: string; orcaHeld?: string; homes: DialSkillHomes; pluginHomes: string[]; codexPlugin?: Record<string, string> }

/** A file read: [unread] when it is there but could not be read (EACCES, EIO, EMFILE), so it reads as empty, and
 *  nothing may be written from that read: it would lose what the file holds. */
export type Read<T> = T & { unread?: true }

const codeOf = (error: unknown): string =>
  error instanceof StateFileUnreadable ? error.failure : (error as NodeJS.ErrnoException).code ?? 'FAILED'

/** [file] parsed as JSON; undefined when it is missing, longer than [max] bytes or not a JSON object. One that is there
 *  but cannot be read throws. One within [max] that is not a JSON object is set aside, so no write puts "empty" over
 *  what it held. */
const readJson = (file: string, max: number): unknown => {
  let fd: number
  try {
    fd = openSync(file, 'r')
  } catch (error) {
    if (codeOf(error) === 'ENOENT') return undefined
    throw error
  }
  // One byte past the limit tells a file at the limit from a longer one.
  const buffer = Buffer.alloc(max + 1)
  let length = 0
  try {
    while (length < buffer.length) {
      const read = readSync(fd, buffer, length, buffer.length - length, null)
      if (read === 0) break
      length += read
    }
  } finally {
    closeSync(fd)
  }
  if (length > max) return undefined
  try {
    return jsonObject(buffer.toString('utf8', 0, length))
  } catch {
    // Read again with the retry: another process may have been writing it. A read again that fails throws, as the
    // first read's open does.
    return requireState(file, jsonObject, 'cache') ?? undefined
  }
}

/** [read], or [empty] said unread when its file could not be read. */
const orUnread = <T extends object>(read: () => T, empty: T): Read<T> => {
  try {
    return read()
  } catch {
    return { ...empty, unread: true }
  }
}

/** Written whole and on disk before it is renamed into place, so a reader, or a crash, never sees half a file. One a
 *  read would drop as longer than [max] bytes is not written: EFBIG. */
const writeJson = (file: string, value: unknown, max: number): string | undefined => {
  const text = `${JSON.stringify(value)}\n`
  if (Buffer.byteLength(text) > max) return 'EFBIG'
  const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`
  try {
    // An enable on a computer where the daemon never ran comes before anything made the data folder.
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
    const fd = openSync(temporary, 'wx', 0o600)
    try {
      writeFileSync(fd, text)
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    renameSync(temporary, file)
    return undefined
  } catch (error) {
    removeQuietly(temporary)
    return codeOf(error)
  }
}

const fields = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {}

/**
 * A path a list holds: a `disable` removes from every folder a list holds, so only a path that names one folder exactly
 * is kept. Equal to its own resolve(): absolute, with no `..`, `.`, `//` or trailing `/`; no control character; at most
 * 1024 bytes. A skill goes only into a folder that passes, so none is written that a list would drop.
 */
export const listable = (path: string): boolean =>
  Buffer.byteLength(path) <= MAX_PATH_BYTES && !CONTROL.test(path) && resolve(path) === path

/** A list damaged or edited by hand keeps only what it may hold. */
const homesOf = (value: unknown): string[] => {
  if (!Array.isArray(value)) return []
  const kept = new Set<string>()
  for (const path of value) {
    if (kept.size === MAX_HOMES) break
    if (typeof path === 'string' && listable(path)) kept.add(path)
  }
  return [...kept]
}

/** A map damaged or edited by hand keeps only the homes a list may hold, each with a version, at most MAX_HOMES:
 *  `disable` removes the plugin from each home it names. */
const codexPluginOf = (value: unknown): Record<string, string> => {
  const kept: Record<string, string> = {}
  let count = 0
  for (const [home, version] of Object.entries(fields(value))) {
    if (count === MAX_HOMES) break
    if (!listable(home) || typeof version !== 'string' || !VERSION.test(version)) continue
    kept[home] = version
    count++
  }
  return kept
}

const settingOf = (dataDir: string): Record<string, unknown> => fields(readJson(join(dataDir, DIAL_SKILL_FILE), MAX_FILE_BYTES))

const writtenOf = (file: Record<string, unknown>): DialSkillHomes => {
  const homes = fields(file.homes)
  return { claude: homesOf(homes.claude), codex: homesOf(homes.codex) }
}

/** The skills folders the command wrote into: a `disable` removes from them too, whatever home the command that runs it
 *  has (its own CODEX_HOME or CLAUDE_CONFIG_DIR). */
export function readWritten(dataDir: string): Read<DialSkillHomes> {
  return orUnread(() => writtenOf(settingOf(dataDir)), { claude: [], codex: [] })
}

/** Only true is a removal: the old menu's booleans at the top of the file are another thing and are not read. */
const removedOf = (file: Record<string, unknown>): DialRemoved => {
  const marks = fields(file.removed)
  const removed: DialRemoved = {}
  if (marks.claude === true) removed.claude = true
  if (marks.codex === true) removed.codex = true
  if (marks.vscode === true) removed.vscode = true
  if (marks.cursor === true) removed.cursor = true
  if (marks.orca === true) removed.orca = true
  return removed
}

export function readRemoved(dataDir: string): Read<DialRemoved> {
  return orUnread(() => removedOf(settingOf(dataDir)), {})
}

/** The Orca homes `harness device claude enable` turned the plugin on in, by real path. */
export function readPluginHomes(dataDir: string): Read<{ homes: string[] }> {
  return orUnread(() => ({ homes: homesOf(settingOf(dataDir).pluginHomes) }), { homes: [] })
}

interface DialSetting { removed: DialRemoved; homes: DialSkillHomes; pluginHomes: string[]; orcaConnected: boolean }

/**
 * dial-skill.json read right before the write and [change]d, so what the change leaves stays; one that cannot be read is
 * left. undefined once saved; else the error's code (EACCES), never its message, which names the path. The old menu's
 * answers are not carried, so they leave the file at its next write.
 */
const rewriteSetting = (dataDir: string, change: (setting: DialSetting) => void): string | undefined => {
  let file: Record<string, unknown>
  try {
    file = settingOf(dataDir)
  } catch (error) {
    return codeOf(error)
  }
  const setting = { removed: removedOf(file), homes: writtenOf(file), pluginHomes: homesOf(file.pluginHomes), orcaConnected: file.orcaConnected === true }
  change(setting)
  const { removed, homes, pluginHomes, orcaConnected } = setting
  return writeJson(join(dataDir, DIAL_SKILL_FILE), {
    ...(Object.keys(removed).length ? { removed } : {}),
    ...(homes.claude.length || homes.codex.length ? { homes } : {}),
    ...(pluginHomes.length ? { pluginHomes } : {}),
    ...(orcaConnected ? { orcaConnected } : {}),
  }, MAX_FILE_BYTES)
}

/** undefined once saved, else the error's code. [written], when given, becomes the folders the command wrote into for
 *  [what], an engine; else they stay. */
export function writeRemoved(dataDir: string, what: keyof DialRemoved, removed: boolean, written?: string[]): string | undefined {
  return rewriteSetting(dataDir, (setting) => {
    if (removed) setting.removed[what] = true
    else delete setting.removed[what]
    // An editor's removal, or Orca's plugin's, has no skills folders: only an engine's are written.
    if (written && (what === 'claude' || what === 'codex')) setting.homes[what] = homesOf(written)
  })
}

/** Replaces the command's Orca homes whole; the removals and the skills folders stay. undefined once saved, else the
 *  error's code. */
export function writePluginHomes(dataDir: string, homes: string[]): string | undefined {
  return rewriteSetting(dataDir, (setting) => {
    setting.pluginHomes = homesOf(homes)
  })
}

/** Whether Orca's plugin was set up by an `enable` (or 0.1.9's connect): one the person removed in Orca since is then
 *  not set up again. Only true counts. */
export function readOrcaConnected(dataDir: string): Read<{ connected: boolean }> {
  return orUnread(() => ({ connected: settingOf(dataDir).orcaConnected === true }), { connected: false })
}

/** undefined once saved, else the error's code. Nothing clears it: a person who removed the plugin in Orca is not
 *  set up again. */
export function writeOrcaConnected(dataDir: string): string | undefined {
  return rewriteSetting(dataDir, (setting) => {
    setting.orcaConnected = true
  })
}

/** A record damaged or edited by hand keeps only what it may hold, and one is written as a read keeps it, so the file
 *  never holds a folder a `disable` would not find. A record from before Orca's homes (#4399) holds none. */
const setupOf = (value: unknown): DialSetupRecord => {
  const file = fields(value)
  const codexPlugin = codexPluginOf(file.codexPlugin)
  return {
    dial: file.dial === true,
    ...(file.accountDial === true ? { accountDial: true as const } : {}),
    ...(typeof file.plugin === 'string' && VERSION.test(file.plugin) ? { plugin: file.plugin } : {}),
    ...(typeof file.vscode === 'string' && VERSION.test(file.vscode) ? { vscode: file.vscode } : {}),
    ...(typeof file.cursor === 'string' && VERSION.test(file.cursor) ? { cursor: file.cursor } : {}),
    ...(typeof file.orca === 'string' && VERSION.test(file.orca) ? { orca: file.orca } : {}),
    ...(typeof file.orcaHeld === 'string' && VERSION.test(file.orcaHeld) ? { orcaHeld: file.orcaHeld } : {}),
    homes: writtenOf(file),
    pluginHomes: homesOf(file.pluginHomes),
    ...(Object.keys(codexPlugin).length ? { codexPlugin } : {}),
  }
}

export function readSetup(dataDir: string): Read<DialSetupRecord> {
  return orUnread(() => setupOf(readJson(join(dataDir, DIAL_SETUP_FILE), MAX_SETUP_BYTES)), setupOf(undefined))
}

/** undefined once saved; else the error's code: EINVAL for a version a read would drop, so the plugin or the extension
 *  would read as never set up, or Orca's plugin as never held. */
export function writeSetup(dataDir: string, record: DialSetupRecord): string | undefined {
  const versions = [record.plugin, record.vscode, record.cursor, record.orca, record.orcaHeld, ...Object.values(record.codexPlugin ?? {})]
  if (versions.some((version) => version !== undefined && !VERSION.test(version))) return 'EINVAL'
  return writeJson(join(dataDir, DIAL_SETUP_FILE), setupOf(record), MAX_SETUP_BYTES)
}
