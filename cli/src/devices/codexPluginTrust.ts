/**
 * The records that let Codex run Harness Device's plugin hooks without asking a person to review them, written as
 * Codex writes them on "Trust" (codex-cli 0.172.0, the spike of 2026-11-26): in the Codex home's config.toml, a
 * `hooks.state` table per hook holding the hash Codex computes of its declaration (`trusted_hash`, the hash of
 * engines/kit/hookReview.ts) and the fingerprint of the installed folder (`trusted_content_hash`).
 *
 * A record tells Codex to run what is in that folder unasked, so it is written only when the folder's fingerprint is
 * the one of the copy this CLI carries: never for a `main` Codex fetched by itself, nor for a file someone edited.
 * Codex computes the fingerprint again at every hook run and refuses a folder that changed since.
 *
 * config.toml has other writers (Codex, Harness's own hook review, the person): only the plugin's own tables change,
 * the way hookReview.ts edits the file (through a link, crash-safe, never a table defined twice), and a file that
 * changed since it was read is read again and redone, at most 3 times, so another writer's change is never dropped.
 * One thing more goes with a write: a leading BOM, which the file is read without (readConfigText) and Codex does not
 * need. A failure is said by its kind alone.
 */
import { createHash, randomUUID } from 'node:crypto'
import { closeSync, constants, fchmodSync, fstatSync, fsyncSync, lstatSync, openSync, readdirSync, readSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join, sep } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { parse as parseToml } from 'smol-toml'
import { hooks } from '../engines/codex/hookContract.js'
import { headers, reviewHash, structure, tablePath, tomlKey, withReviewRecords } from '../engines/kit/hookReview.js'
import { hookFileVersion } from '../engines/kit/nativeHookFiles.js'
import { removeQuietly } from '../lib/removePath.js'
import { pauseSync, RENAME_TRIES, RENAME_WAIT_MS, syncStateDirectory } from '../lib/secureState.js'
import { settingsText } from '../lib/settingsText.js'
import { DIAL_PLUGIN_ID } from './dialSkill.js'

export const CODEX_HOOKS_FILE = 'hooks/codex.json'
/** The fields of a command hook reviewHash hashes. Codex hashes every field of a hook it reads, so a field outside these
 *  makes its hash and Harness's records differ. */
export const HASHED_HOOK_KEYS: readonly string[] = ['type', 'command', 'timeout', 'async']

/** Codex's record of a reviewed hook. A plugin hook's matcher is part of its hash for each event Codex keeps one for
 *  (codex-rs `matcher_pattern_for_event`, hooks/src/events/common.rs, 0.172.0), PermissionRequest among them, which
 *  Harness's native hooks give none (the spike: `hooks/list`'s hash of a plugin hook with `matcher: "*"`). */
const REVIEWED = { ...hooks.settings.reviewed!, matcherEvents: ['PreToolUse', 'PermissionRequest', 'PostToolUse', 'SessionStart'] }
const CONTENT = { ...REVIEWED, key: 'trusted_content_hash' }

/** Bounds of what is read: the plugin is a few files of a few KB. */
const MAX_ENTRIES = 1000
const MAX_PLUGIN_BYTES = 8 * 1024 * 1024
const MAX_CONFIG_BYTES = 1024 * 1024
const MAX_HOOKS_BYTES = 1024 * 1024
const ATTEMPTS = 3

/** One entry of Codex's walk: its path from the root, with the platform's separator, and a file's bytes (null: a
 *  folder). */
interface Entry { path: string; bytes: Buffer | null }

/** What Codex leaves out: Python's bytecode, environments and package metadata. */
const skipped = (name: string): boolean => name === '__pycache__' || name === '.venv' || name.endsWith('.pyc') || name.endsWith('.egg-info')
const byBytes = (a: string, b: string): number => Buffer.compare(Buffer.from(a), Buffer.from(b))
const u64 = (value: number): Buffer => {
  const bytes = Buffer.alloc(8)
  bytes.writeBigUInt64LE(BigInt(value))
  return bytes
}

/** Codex's bundle fingerprint (hooks/src/engine/plugin_fingerprint.rs) of entries in its walk's order: depth first,
 *  each folder's names in UTF-8 byte order. */
function fingerprint(entries: readonly Entry[]): string {
  const hash = createHash('sha256').update('codex-plugin-bundle-v1')
  for (const { path, bytes } of entries) {
    const name = Buffer.from(path)
    hash.update(u64(name.length)).update(name)
    if (bytes === null) hash.update('directory')
    else hash.update('file').update(u64(bytes.length)).update(bytes)
  }
  return `sha256:${hash.digest('hex')}`
}

/**
 * A regular file's bytes, at most its size when opened. A FIFO is never waited on; a file that is not one, or is past
 * [max] bytes, throws. A file another writer changes meanwhile reads short or stale, which costs nothing: such a
 * folder's fingerprint is not the expected one, and such a config.toml is not the text read again before the write.
 */
function fileBytes(path: string, max: number, flags = 0): Buffer {
  // Windows defines no O_NONBLOCK: there the open is a plain read-only one.
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | flags)
  try {
    const stats = fstatSync(fd)
    if (!stats.isFile() || stats.size > max) throw new Error('not a file within its bound')
    const buffer = Buffer.alloc(stats.size)
    return buffer.subarray(0, readSync(fd, buffer, 0, stats.size, 0))
  } finally {
    closeSync(fd)
  }
}

/** The folder's entries as Codex walks them. A link (the root too), or anything but a file or folder, fails Codex's
 *  own walk and throws here; so does a tree past the bounds. */
function folderEntries(root: string): Entry[] {
  const entries: Entry[] = []
  const pending: Array<[string, string]> = [[root, '']]
  let listed = 1, bytes = 0
  for (let next = pending.pop(); next; next = pending.pop()) {
    const [path, name] = next
    const stats = lstatSync(path)
    if (stats.isDirectory()) {
      entries.push({ path: name, bytes: null })
      const children = readdirSync(path).filter((child) => !skipped(child)).sort(byBytes)
      listed += children.length
      if (listed > MAX_ENTRIES) throw new Error('the plugin has too many entries')
      for (const child of children.reverse()) pending.push([join(path, child), name ? `${name}${sep}${child}` : child])
    } else if (stats.isFile()) {
      const content = fileBytes(path, MAX_PLUGIN_BYTES - bytes)
      bytes += content.length
      entries.push({ path: name, bytes: content })
    } else {
      throw new Error('the plugin holds an entry that is neither a file nor a folder')
    }
  }
  return entries
}

/** The fingerprint Codex computes of the plugin folder at [root]. */
export function pluginContentHash(root: string): string {
  return fingerprint(folderEntries(root))
}

/** A folder holding a map's files, as nested maps: a file's bytes, or a folder's names. */
type Tree = Map<string, Tree | Buffer>

/**
 * The fingerprint Codex would compute on [platform] of a folder holding exactly [files] (`/`-separated paths from its
 * root to UTF-8 text): the copy this CLI carries, before any of it is on disk.
 */
export function filesContentHash(files: Readonly<Record<string, string>>, platform: NodeJS.Platform): string {
  const root: Tree = new Map()
  for (const [path, text] of Object.entries(files)) {
    const names = path.split('/')
    let folder = root
    for (const name of names.slice(0, -1)) {
      let child = folder.get(name)
      if (!(child instanceof Map)) folder.set(name, child = new Map())
      folder = child
    }
    folder.set(names[names.length - 1], Buffer.from(text))
  }
  const separator = platform === 'win32' ? '\\' : '/'
  const entries: Entry[] = []
  const walk = (folder: Tree, path: string): void => {
    entries.push({ path, bytes: null })
    for (const name of [...folder.keys()].filter((child) => !skipped(child)).sort(byBytes)) {
      const child = folder.get(name)!, childPath = path ? `${path}${separator}${name}` : name
      if (child instanceof Map) walk(child, childPath)
      else entries.push({ path: childPath, bytes: child })
    }
  }
  walk(root, '')
  return fingerprint(entries)
}

export interface PluginTrustRecord { key: string; trustedHash: string; contentHash: string }

interface HookGroup { matcher?: unknown; hooks?: unknown }
interface Hook { type?: unknown; command?: unknown; timeout?: number; async?: boolean }

/**
 * The records the plugin at [root] needs, one per command hook its own hooks file declares for an event Codex reviews,
 * keyed as Codex keys a plugin's hook: the plugin, the file from its root, the event's label, the group's and the
 * hook's place. Throws when the folder cannot be walked or its hooks file read or parsed.
 */
export function pluginTrustRecords(root: string): PluginTrustRecord[] {
  const entries = folderEntries(root)
  return trustRecords(entries, fingerprint(entries))
}

/** pluginTrustRecords of a folder walked once: the declarations are read from the bytes that were fingerprinted. */
function trustRecords(entries: readonly Entry[], contentHash: string): PluginTrustRecord[] {
  const file = entries.find((entry) => entry.path === CODEX_HOOKS_FILE.split('/').join(sep))
  if (!file?.bytes) throw new Error('the plugin has no hooks file')
  const declared = (JSON.parse(settingsText(file.bytes)) as { hooks?: Record<string, unknown> }).hooks
  const records: PluginTrustRecord[] = []
  for (const [event, label] of Object.entries(REVIEWED.events)) {
    const groups = declared?.[event]
    if (!Array.isArray(groups)) continue
    groups.forEach((group: HookGroup, groupIndex) => {
      if (!Array.isArray(group?.hooks)) return
      group.hooks.forEach((hook: Hook, hookIndex) => {
        if (hook?.type !== 'command' || typeof hook.command !== 'string') return
        const matcher = typeof group.matcher === 'string' ? group.matcher : undefined
        // Codex's side (openai/codex codex-rs, read at 0.172.0-0.178.0):
        // - hooks/src/engine/plugin_trust.rs `PluginHookTrust::matches_hash`: the declaration hash first, then the
        //   folder fingerprint; either failing says "plugin contents changed".
        // - hooks/src/engine/plugin_fingerprint.rs `plugin_content_hash`: unchanged from 0.172.0 to 0.178.0.
        // - hooks/src/engine/discovery.rs `hook_hash`: the TOML of the event, matcher and handler as read.
        // - protocol/src/hooks.rs `HookHandlerConfig::Command`: gained `onFailure` in 0.173.0, left out when unset, and
        //   `includeWorkspaceRoots` in 0.178.0, left out when false.
        // reviewHash hashes only HASHED_HOOK_KEYS, so hooks/codex.json carries no other field: one Codex hashes and
        // Harness does not fails every hook's trust.
        records.push({
          key: `${DIAL_PLUGIN_ID}:${CODEX_HOOKS_FILE}:${label}:${groupIndex}:${hookIndex}`,
          trustedHash: reviewHash(REVIEWED, event, matcher, { command: hook.command, timeout: hook.timeout, async: hook.async }),
          contentHash,
        })
      })
    })
  }
  return records
}

/**
 * Whether the hooks file of the plugin installed at [root] gives a hook a field outside HASHED_HOOK_KEYS: a Codex that
 * hashes that field matches none of Harness's records, and fails every hook. false when the file is not a regular file
 * within MAX_HOOKS_BYTES, or does not parse. It is read only within the folder: the root, `hooks` or the file a link
 * reads nothing (Windows defines no O_NOFOLLOW: there the file's own lstat stands for it).
 */
export function hooksOutsideHash(root: string): boolean {
  const file = join(root, CODEX_HOOKS_FILE)
  let declared: unknown
  try {
    if ([root, dirname(file), file].some((path) => lstatSync(path).isSymbolicLink())) return false
    declared = (JSON.parse(settingsText(fileBytes(file, MAX_HOOKS_BYTES, constants.O_NOFOLLOW ?? 0))) as { hooks?: unknown }).hooks
  } catch {
    return false
  }
  if (!declared || typeof declared !== 'object') return false
  return Object.values(declared).some((groups) => Array.isArray(groups) && groups.some((group: HookGroup) =>
    Array.isArray(group?.hooks) && group.hooks.some((hook: unknown) =>
      hook !== null && typeof hook === 'object' && Object.keys(hook).some((key) => !HASHED_HOOK_KEYS.includes(key)))))
}

/**
 * A Codex home's config.toml as text (its target's, when it is a link), or null when there is none. Throws for a file
 * past 1 MiB, one that is not a regular file, and bytes that are not UTF-8: nothing is written into text that could be
 * mojibake.
 */
export function readConfigText(file: string): string | null {
  try {
    return settingsText(fileBytes(file, MAX_CONFIG_BYTES))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

/** Another writer changed config.toml after the text a write was made from was read: that write starts over. */
class ConfigChanged extends Error {}

/** What Windows answers, for a moment, to a rename onto a file another program holds open (windowsFiles.ts). */
const HELD = new Set(['EPERM', 'EACCES', 'EBUSY'])

/**
 * [file]'s target, through a link, replaced by [text] while it still holds [read], crash-safe as nativeHookFiles.ts
 * publishes Codex's config for hookReview.ts: the text goes into a file beside it, with its mode, and is flushed; the
 * target's version is checked again right before the rename; its folder is flushed after. A failure leaves config.toml
 * as it was and no file beside it. Throws ConfigChanged when another writer changed config.toml first.
 *
 * Synchronous, as writePluginTrust and its callers are, so a target held open on Windows is tried again the way
 * secureState.ts's writer does: renameReplacing waits with promises.
 */
export function replaceConfigText(file: string, text: string, read: string): void {
  const target = realpathSync(file)
  const before = lstatSync(target, { bigint: true })
  // Read after the version was taken: a change made after this read moves the version the rename is checked against.
  if (readConfigText(target) !== read) throw new ConfigChanged()
  const mode = Number(before.mode & 0o777n)
  const temporary = join(dirname(target), `.harness-codex-${randomUUID()}.tmp`)
  try {
    const fd = openSync(temporary, 'wx', mode)
    try {
      // open's mode is narrowed by the umask: the file keeps exactly its own.
      fchmodSync(fd, mode)
      writeFileSync(fd, text)
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    for (let tried = 1; ; tried++) {
      if (hookFileVersion(lstatSync(target, { bigint: true })) !== hookFileVersion(before)) throw new ConfigChanged()
      try {
        renameSync(temporary, target)
        break
      } catch (error) {
        if (process.platform !== 'win32' || tried >= RENAME_TRIES || !HELD.has((error as NodeJS.ErrnoException).code ?? '')) throw error
        pauseSync(RENAME_WAIT_MS)
      }
    }
  } catch (error) {
    removeQuietly(temporary)
    throw error
  }
  syncStateDirectory(dirname(target))
}

type EditFailure = 'unreadable' | 'unparsed' | 'unsafe' | 'changed' | 'write'
export type TrustFailure = 'plugin' | 'differs' | 'missing' | EditFailure
export type TrustWrite = { ok: true; changed: boolean } | { ok: false; kind: TrustFailure }
export type TrustRemoval = { ok: true; removed: number } | { ok: false; kind: EditFailure }

const parsed = (text: string) => parseToml(text, { integersAsBigInt: true, maxDepth: 64 })
const parses = (text: string): boolean => {
  try {
    parsed(text)
    return true
  } catch {
    return false
  }
}

/** [text] with both fields of each record in its own table; 'unsafe' where the file defines `hooks.state` in a form an
 *  edit could make invalid. */
function withTrust(text: string, records: readonly PluginTrustRecord[]): string | 'unsafe' {
  const declared = withReviewRecords(text, REVIEWED, new Map(records.map((record) => [record.key, record.trustedHash])))
  if (declared === 'unsafe') return declared
  const hashed = declared === 'unchanged' ? text : declared
  const both = withReviewRecords(hashed, CONTENT, new Map(records.map((record) => [record.key, record.contentHash])))
  return both === 'unchanged' ? hashed : both
}

/** config.toml's reader and replacer. The replacer is handed the text the new one was made from, which it replaces only
 *  while the file still holds it. */
interface ConfigIo { read(file: string): string | null; replace(file: string, text: string, read: string): void }
const CONFIG_IO: ConfigIo = { read: readConfigText, replace: replaceConfigText }

/** [codexHome]'s config.toml as [edit] makes it, made again from the file's new text when another writer changes it. */
function editConfig(codexHome: string, edit: (text: string) => string | 'unsafe', io: ConfigIo): { ok: true; changed: boolean } | { ok: false; kind: 'missing' | EditFailure } {
  const failed = (kind: 'missing' | EditFailure) => ({ ok: false as const, kind })
  const file = join(codexHome, REVIEWED.fileName)
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    let text: string | null, now: string | null
    try {
      text = io.read(file)
    } catch {
      return failed('unreadable')
    }
    if (text === null) return failed('missing')
    if (!parses(text)) return failed('unparsed')
    const next = edit(text)
    if (next === 'unsafe' || !parses(next)) return failed('unsafe')
    if (next === text) return { ok: true, changed: false }
    try {
      now = io.read(file)
    } catch {
      return failed('unreadable')
    }
    // Another writer changed the file since it was read: its change is kept by starting over from it.
    if (now !== text) continue
    try {
      io.replace(file, next, text)
    } catch (error) {
      // Changed between that check and the rename: kept the same way.
      if (error instanceof ConfigChanged) continue
      return failed('write')
    }
    return { ok: true, changed: true }
  }
  return failed('changed')
}

/**
 * Trust the plugin installed at [root] in [codexHome]'s config.toml, only when its fingerprint is [expected], the
 * carried copy's. A missing config.toml is left missing: Codex writes it when it installs the plugin.
 */
export function writePluginTrust(codexHome: string, root: string, expected: string, io: ConfigIo = CONFIG_IO): TrustWrite {
  const failed = (kind: TrustFailure): TrustWrite => ({ ok: false, kind })
  let entries: Entry[]
  try {
    entries = folderEntries(root)
  } catch {
    return failed('plugin')
  }
  // The fingerprint first: a folder edited by hand, its hooks file emptied, removed or broken among the edits, differs
  // from the carried copy, whatever it declares.
  if (fingerprint(entries) !== expected) return failed('differs')
  let records: PluginTrustRecord[]
  try {
    records = trustRecords(entries, expected)
  } catch {
    return failed('plugin')
  }
  // The carried copy itself declaring no hook would leave nothing trusted while saying it is.
  if (records.length === 0) return failed('plugin')
  return editConfig(codexHome, (text) => withTrust(text, records), io)
}

const OWN_KEY = `${DIAL_PLUGIN_ID}:`
const OWN_HEADER = new RegExp(String.raw`^[ \t]*\[[ \t]*${tablePath(REVIEWED.table)}[ \t]*\.[ \t]*("(?:[^"\\\r\n]|\\.)*"|'[^'\r\n]*')[ \t]*\]`)

/** Where the table whose header ends at [from] ends, before [end]: after its last field and the blank lines that
 *  follow. A comment below them is about what comes next. */
function tableEnd(shape: string, from: number, end: number): number {
  let last = from
  for (let start = from; start < end;) {
    const newline = shape.indexOf('\n', start)
    const next = newline === -1 ? end : newline + 1
    const line = shape.slice(start, next).trim()
    if (line === '' ? start === last : !line.startsWith('#')) last = next
    start = next
  }
  return last
}

/** What config.toml says besides the plugin's records, and how many of those it holds in any spelling. Tables left
 *  empty above them are left out: a header of a record defines them. */
function besideTrust(text: string): { settings: object; records: number } {
  const settings: Record<string, unknown> = parsed(text)
  const hooksTable = settings.hooks as { state?: Record<string, unknown> } | undefined
  const state = hooksTable?.state ?? {}
  const own = Object.keys(state).filter((key) => key.startsWith(OWN_KEY))
  for (const key of own) delete state[key]
  if (hooksTable?.state && Object.keys(hooksTable.state).length === 0) delete hooksTable.state
  if (hooksTable && Object.keys(hooksTable).length === 0) delete settings.hooks
  return { settings, records: own.length }
}

/** [text] without the plugin's tables; 'unsafe' where a record is spelled another way, or the edit would cost anything
 *  else: the headers are found by lines, so what the parser reads of both texts is compared. */
function withoutTrust(text: string): { text: string; removed: number } | 'unsafe' {
  const shape = structure(text)
  const list = headers(shape)
  let next = '', kept = 0, removed = 0
  for (const [i, line] of list.entries()) {
    const match = OWN_HEADER.exec(line.text)
    if (!match || !tomlKey(match[1])?.startsWith(OWN_KEY)) continue
    next += text.slice(kept, line.start)
    kept = tableEnd(shape, Math.min(line.end + 1, text.length), list[i + 1]?.start ?? text.length)
    removed++
  }
  next += text.slice(kept)
  if (!parses(next)) return 'unsafe'
  const after = besideTrust(next)
  return after.records === 0 && isDeepStrictEqual(after.settings, besideTrust(text).settings) ? { text: next, removed } : 'unsafe'
}

/**
 * `harness uninstall`: the plugin's trust records taken out of [codexHome]'s config.toml, whatever their tables hold:
 * a record left behind would let Codex run the plugin unasked should it come back. No config.toml holds none.
 */
export function removePluginTrust(codexHome: string, io: ConfigIo = CONFIG_IO): TrustRemoval {
  let removed = 0
  const edited = editConfig(codexHome, (text) => {
    const without = withoutTrust(text)
    if (without === 'unsafe') return without
    removed = without.removed
    return without.text
  }, io)
  if (edited.ok) return { ok: true, removed }
  return edited.kind === 'missing' ? { ok: true, removed: 0 } : { ok: false, kind: edited.kind }
}
