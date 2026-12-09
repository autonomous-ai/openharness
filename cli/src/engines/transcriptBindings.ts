/** Eager native transcript authority shared by binding, Stop and resume preflight. */
import type { BigIntStats } from 'node:fs'
import { basename, dirname, join, relative } from 'node:path'
import { env } from '../config/env.js'
import { engineHomeSnapshot, sessionRoots, type EngineHomeSnapshot } from '../lib/engineHomes.js'
import { staysInside } from '../lib/pathContainment.js'
import { controlIdentity as claudeIdentity } from './claude/sessionStore.js'
import { PI_CONTROL_IDENTITY } from './pi/contract.js'
import { CURSOR_TRANSCRIPT, cursorDataDir } from './cursor/contract.js'
import { GROK_TRANSCRIPT } from './grok/contract.js'
import { AGY_TRANSCRIPT } from './agy/contract.js'
import { COPILOT_TRANSCRIPT } from './copilot/contract.js'
import { transcriptNamed } from './kit/sessionLocation.js'
import { NativeFiles } from './kit/nativeFiles.js'
import type { ControlIdentityRule } from './kit/controlIdentity.js'
import { nativeFileKey } from './kit/nativePaths.js'
import { nativeUnavailable } from './kit/nativeEvidence.js'
import { sessionStoreOf } from './sessionStoreContracts.js'
import type { AgentEngine } from './types.js'
import { accountHome } from '../config/harnessHome.js'

/** Null means the engine stores conversations in a database, or is only a shell. */
export const transcriptRoot: Readonly<Record<AgentEngine, (() => string) | 'store' | null>> = {
  amp: () => env.AMP_SESSIONS_DIR,
  muse: () => join(env.MUSE_HOME, 'sessions'),
  codex: 'store',
  grok: () => join(env.GROK_HOME, 'sessions'),
  agy: () => join(env.AGY_HOME, 'brain'),
  copilot: () => join(env.COPILOT_HOME, 'session-state'),
  cursor: () => join(cursorDataDir(), 'projects'),
  pi: () => join(env.PI_HOME, 'agent', 'sessions'),
  omp: () => join(accountHome(), '.omp', 'agent', 'sessions'),
  commandcode: () => join(env.COMMANDCODE_HOME, 'projects'),
  claude: 'store',
  opencode: null, kilo: null, hermes: null, devin: null, openclaw: null, terminal: null,
}
export const engineKeepsTranscriptFile = (engine: AgentEngine): boolean => transcriptRoot[engine] !== null
export const needsHomeCatalog = (engine: AgentEngine, profile?: string | null): boolean =>
  transcriptRoot[engine] === 'store' && !(sessionStoreOf(engine)?.sessions.profile && profile)

/** The engines that declare where a conversation's transcript lies (their contracts' `*_TRANSCRIPT`). */
export const transcriptLocations = { cursor: CURSOR_TRANSCRIPT, grok: GROK_TRANSCRIPT, agy: AGY_TRANSCRIPT, copilot: COPILOT_TRANSCRIPT }

/** Whether `path` is named as `engine`'s transcript of conversation `id`: by the engine's declared layout where it has
 *  one (#4901: Antigravity's sits two folders below its conversation's, which the id-in-name forms never took, so no
 *  Antigravity harness could be deleted), else by the id in the file's name or its folder's. */
export function transcriptNamedFor(engine: AgentEngine, id: string, path: string, platform: NodeJS.Platform = process.platform): boolean {
  const windows = platform === 'win32'
  if (Object.hasOwn(transcriptLocations, engine)) {
    return transcriptNamed(transcriptLocations[engine as keyof typeof transcriptLocations], id, path, windows)
  }
  const [name, folder] = path.split(windows ? /[\\/]/ : '/').reverse()
  return folder === id || name === `${id}.jsonl` || name === `${id}.json`
    || name.endsWith(`-${id}.jsonl`) || name.endsWith(`_${id}.jsonl`)
}

/** One explicit load batch can reuse root ancestry, including absent roots, then fence it
 * once before publishing its dependent rows. This proof never survives the operation. */
export function transcriptRootEvidence(engine: AgentEngine, profile?: string, snapshot?: EngineHomeSnapshot) {
  const files = new NativeFiles(), root = transcriptRoot[engine]
  const ownSnapshot = !snapshot && needsHomeCatalog(engine, profile) ? engineHomeSnapshot() : undefined
  const roots = root === 'store' ? sessionRoots(engine, profile, snapshot ?? ownSnapshot) : root ? [root()] : []
  const directories = roots.flatMap(path => {
    const location = files.locate(path, true)
    if (!location) return []
    if (!location.info.isDirectory()) return nativeUnavailable('a transcript root is not a directory')
    return [{ original: path, ...location }]
  })
  return { directories, verify(): void { files.verify(); ownSnapshot?.verify() } }
}

/** A deterministic engine locator can precede its directories. Retain the first
 * missing component and its owned ancestor (the anchor); a dangling alias is not absence. */
function futureDirectory(files: NativeFiles, path: string): { path: string; present: boolean; anchor: { path: string; info: BigIntStats } } {
  if (path.split('/').includes('..')) return nativeUnavailable('an unwritten transcript has an unresolved parent step')
  const suffix: string[] = []
  for (let at = path;; at = dirname(at)) {
    files.budget.step()
    const location = files.locate(at, true)
    if (location) {
      if (!location.info.isDirectory()) return nativeUnavailable('the announced transcript ancestor is not a directory')
      if (typeof process.getuid === 'function' && location.info.uid !== BigInt(process.getuid())) {
        return nativeUnavailable('the announced transcript ancestor has an unconfirmed owner')
      }
      if (suffix.length && !files.paths.absentLeaf(join(location.path, suffix[0]))) {
        return nativeUnavailable('the announced transcript ancestor is not a proven absent leaf')
      }
      return { path: join(location.path, ...suffix), present: !suffix.length, anchor: location }
    }
    if (suffix.length >= 64 || at === dirname(at)) return nativeUnavailable('the unwritten transcript ancestor limit was reached')
    suffix.unshift(basename(at))
  }
}

/** Cursor names a transcript `agent-transcripts/<id>/<id>.jsonl`. */
const cursorShaped = (actual: string): boolean => !!basename(actual).replace(/\.jsonl$/, '')
  && basename(dirname(actual)) === basename(actual).replace(/\.jsonl$/, '') && basename(dirname(dirname(actual))) === 'agent-transcripts'

/** A caller can supply its explicit synchronous batch proofs and verify them before publication.
 * Only core-derived locators may name directories that the engine has not written yet. `'gone'` proves a
 * recorded transcript absent from its nearest existing folder, for deleting it (`absent`). */
export function transcriptEvidence(engine: AgentEngine, path: string, profile?: string,
  allowMissing: boolean | 'derived' | 'gone' = false, snapshot?: EngineHomeSnapshot, roots?: ReturnType<typeof transcriptRootEvidence>,
) {
  const files = new NativeFiles(), root = transcriptRoot[engine]
  const scope = roots ?? transcriptRootEvidence(engine, profile, snapshot)
  const location = root ? files.file(path, true) : null
  if (!location && allowMissing === 'gone') {
    // 102 stopped Claude Code harnesses on one Mac had lost their transcript and its project folder, and the
    // parent-only proof below could not confirm the absence, so none could be deleted (#4901). The nearest folder
    // that exists stands in for the parent: owned, a directory, a root or inside one, the first missing step below
    // it a proven absent leaf (never a dangling link), and every step held unchanged until `verify`.
    const missing = futureDirectory(files, dirname(path)), actual = join(missing.path, basename(path))
    if (missing.present && !files.paths.absentLeaf(actual)) return nativeUnavailable('the announced transcript is not a proven absent leaf')
    const { anchor } = missing, key = nativeFileKey(anchor.info)
    const matchingRoots = scope.directories.filter(directory => nativeFileKey(directory.info) === key
      || files.paths.within(anchor.path, [directory.info]))
    return { valid: matchingRoots.length > 0 && (engine !== 'cursor' || cursorShaped(actual)), files, matchingRoots,
      absent: { path: actual, anchor: key },
      verify(selected = path): void { files.verify(selected); if (!roots) scope.verify() } }
  }
  if (!location && allowMissing === 'derived') {
    if (typeof root !== 'function') return nativeUnavailable('the unwritten transcript has no deterministic root')
    const parent = futureDirectory(files, dirname(path)), declared = futureDirectory(files, root())
    const actual = join(parent.path, basename(path))
    if (parent.present && !files.paths.absentLeaf(actual)) {
      return nativeUnavailable('the announced transcript is not a proven absent leaf')
    }
    const member = relative(declared.path, actual)
    return { valid: !!member && staysInside(member), files,
      matchingRoots: scope.directories,
      verify(selected = path): void { files.verify(selected); if (!roots) scope.verify() } }
  }
  const parent = !location && allowMissing ? files.locate(dirname(path), true) : null
  if (parent && !parent.info.isDirectory()) return nativeUnavailable('the announced transcript parent is not a directory')
  if (parent && typeof process.getuid === 'function' && parent.info.uid !== BigInt(process.getuid())) {
    return nativeUnavailable('the announced transcript parent has an unconfirmed owner')
  }
  if (parent && !files.paths.absentLeaf(join(parent.path, basename(path)))) {
    return nativeUnavailable('the announced transcript is not a proven absent leaf')
  }
  const actual = location?.path ?? (parent ? join(parent.path, basename(path)) : null)
  const matchingRoots = actual ? scope.directories.filter(directory => files.paths.within(actual, [directory.info])) : []
  const valid = !!actual && matchingRoots.length > 0 && (engine !== 'cursor' || cursorShaped(actual))
  return {
    valid, files, matchingRoots,
    verify(selected = path): void { files.verify(selected); if (!roots) scope.verify() },
  }
}

/** Parent repair requires the complete declared pool, including unreadable or excluded candidates. */
function parentTranscript(files: NativeFiles, engine: AgentEngine, id: string,
  roots: ReturnType<typeof transcriptRootEvidence>['directories'],
): string | null {
  const store = sessionStoreOf(engine), rule = store?.byId
  if (rule?.layout !== 'walk' || !store?.first || !rule.id.test(id)) return null
  const visited = new Set<string>(), selected = new Map<string, string>()
  let candidates = 0
  const walk = (path: string, depth: number): void => {
    if (depth > 32) return nativeUnavailable('the binding transcript depth limit was reached')
    const location = files.locate(path, true)
    if (!location) return
    if (!location.info.isDirectory()) return nativeUnavailable('a binding transcript directory is not a directory')
    if (!roots.some(root => nativeFileKey(root.info) === nativeFileKey(location.info))
      && !files.paths.within(location.path, roots.map(root => root.info))) {
      return nativeUnavailable('a binding parent directory escaped its transcript roots')
    }
    const key = nativeFileKey(location.info)
    if (visited.has(key)) return
    visited.add(key)
    for (const name of files.entries(path)) {
      const candidate = join(path, name)
      if (name.endsWith(rule.suffix) && name.includes(id)) {
        if (++candidates > 64) return nativeUnavailable('the binding transcript candidate limit was reached')
        const file = files.file(candidate)!
        if (!files.paths.within(file.path, roots.map(root => root.info))) {
          return nativeUnavailable('a binding parent candidate escaped its transcript roots')
        }
        const meta = files.header(candidate, store.first!)
        if (meta.id === id && !meta.isSubagent) selected.set(nativeFileKey(file.info), selected.get(nativeFileKey(file.info)) ?? candidate)
      } else if (!name.includes('.')) {
        const child = files.locate(candidate)!
        if (child.info.isDirectory()) walk(candidate, depth + 1)
      }
    }
  }
  for (const root of roots) walk(root.original, 0)
  if (selected.size > 1) return nativeUnavailable('more than one transcript matches the bound parent conversation')
  return selected.values().next().value ?? null
}

/** Validate a saved binding and repair a conclusively identified child overwrite before committing. */
type BindingPolicy = 'repair-parent' | 'candidate-only'
export function savedTranscriptEvidence(engine: AgentEngine, sessionId: string, path: string,
  profile?: string, snapshot?: EngineHomeSnapshot, roots?: ReturnType<typeof transcriptRootEvidence>,
  policy: BindingPolicy = 'repair-parent',
) {
  const proof = transcriptEvidence(engine, path, profile, false, snapshot, roots)
  let selected: string | null = proof.valid ? path : null
  const store = sessionStoreOf(engine)
  if (selected && store?.first) {
    const meta = proof.files.header(selected, store.first)
    if (meta.isSubagent) {
      selected = policy === 'repair-parent' && store.repairsOverwrittenParent && meta.parentThreadId === sessionId
        ? parentTranscript(proof.files, engine, sessionId, proof.matchingRoots) : null
    } else if (meta.id !== sessionId) {
      return nativeUnavailable('the saved transcript names a different conversation')
    }
  }
  const fileKey = selected ? nativeFileKey(proof.files.file(selected)!.info) : null
  return { path: selected, fileKey, verify: () => proof.verify(selected ?? path) }
}

/** Keep immutable identity across awaits, not a lookup's expiring work budget.
 * Each control boundary earns fresh header, root and catalog evidence before acting. */
export function controlTranscriptEvidence(engine: AgentEngine, sessionId: string, path: string, profile?: string, cwd?: string | null,
  policy: BindingPolicy = 'repair-parent') {
  const read = () => {
    // Repair workers supply candidates, never permission to discover a replacement in core. Keep that policy on
    // every verification; a header may become a child overwrite after the first proof was captured.
    const proof = savedTranscriptEvidence(engine, sessionId, path, profile, undefined, undefined, policy)
    if (!proof.path) return nativeUnavailable('the saved conversation file is unavailable')
    const rule: ControlIdentityRule | undefined = engine === 'claude' ? claudeIdentity : engine === 'pi' ? PI_CONTROL_IDENTITY : undefined
    if (rule) {
      const files = new NativeFiles()
      const head = files.opening(proof.path, rule)
      if (head.fileKey !== proof.fileKey) return nativeUnavailable('the conversation opening belongs to a replaced file')
      if (head.id !== sessionId || head.delegated) return nativeUnavailable('the saved transcript names a different or delegated conversation')
      if (rule.canonicalWorkspace) {
        if (!cwd) return nativeUnavailable('the saved conversation workspace is unavailable')
        const expected = files.locate(cwd), actual = files.locate(head.cwd)
        if (!expected?.info.isDirectory() || !actual?.info.isDirectory()
          || nativeFileKey(expected.info) !== nativeFileKey(actual.info)) return nativeUnavailable('the saved conversation workspace does not match')
      }
      files.verify(proof.path)
    }
    proof.verify()
    return { path: proof.path, fileKey: proof.fileKey }
  }
  const before = read()
  return { path: before.path, verify(openedFileKey?: string): void {
    const after = read()
    if (after.path !== before.path || after.fileKey !== before.fileKey
      || openedFileKey !== undefined && openedFileKey !== before.fileKey) {
      nativeUnavailable('the saved conversation file was replaced during the operation')
    }
  } }
}
