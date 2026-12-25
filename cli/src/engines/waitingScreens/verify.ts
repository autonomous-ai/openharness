// The waiting screens check (#5625): what keeps a Claude Code or Codex version from counting as verified. Pure, so the
// spec and each engine's check feed it committed snapshots and a reader, and it never reaches the disk or GitHub.
import { parseVersion, versionAtLeast } from '../kit/runtime.js'
import type { Capture, Engine, ReadCapture, Screen, Snapshot } from './ledger.js'

const label = (capture: Capture) =>
  'export' in capture ? `${capture.file} ${capture.export}${capture.key === undefined ? '' : ` "${capture.key}"`}` : capture.file

/**
 * The ledger's screens none of whose words a new version's binary holds (#6250). A screen drawn in other words adds no
 * source, as it is not new, so nothing else says so: 2.1.358 asked for a folder's trust in new words that nobody read.
 */
export function rewordedScreens(ledger: readonly Screen[], binary: Uint8Array): string[] {
  const bytes = Buffer.from(binary.buffer, binary.byteOffset, binary.byteLength)
  // As bytes: a search in UTF-16LE looks at even offsets only.
  const holds = (words: string) => bytes.includes(Buffer.from(words, 'latin1')) || bytes.includes(Buffer.from(words, 'utf16le'))
  return ledger.filter((screen) => screen.words && !screen.words.some(holds)).map((screen) => screen.id)
}

/** Every reason `version` does not count as verified for `engine`, in a fixed order; empty when it does. */
export function verifyProblems(
  engine: Engine,
  version: string,
  ledger: readonly Screen[],
  snapshots: readonly Snapshot[],
  baseline: string,
  read: ReadCapture,
): string[] {
  const problems: string[] = []
  const own = snapshots.filter((snapshot) => snapshot.engine === engine)
  // A verified version is one exact version: a patch above it has no snapshot, so it is not verified.
  const current = own.find((snapshot) => snapshot.version === version)
  const base = own.find((snapshot) => snapshot.version === baseline)
  if (!current) problems.push(`no ${engine} snapshot for ${version}`)
  if (!base) problems.push(`no ${engine} snapshot for the baseline ${baseline}`)

  const mapped = new Set(ledger.flatMap((screen) => screen.sources))
  const grandfathered = new Set(base?.sources.map((source) => source.id))
  if (current && base) {
    for (const source of current.sources) {
      if (grandfathered.has(source.id) || mapped.has(source.id)) continue
      problems.push(`${engine} ${version}: source ${source.id} (${source.where}) is new since ${baseline} and no screen maps it`)
    }
  }

  const known = new Set(own.flatMap((snapshot) => snapshot.sources.map((source) => source.id)))
  // A source's version: its own (Claude Code's CHANGELOG section), else the lowest snapshot at or above the baseline
  // that lists it (Codex): one dropped before the baseline and brought back is new from where it came back. An own
  // version that does not parse falls back to the snapshot's, so a typo still needs a capture rather than none.
  const floor = parseVersion(baseline)
  const sourceVersion = new Map<string, string>()
  for (const snapshot of own) {
    const at = parseVersion(snapshot.version)
    if (!at || (floor && !versionAtLeast(snapshot.version, floor))) continue
    for (const source of snapshot.sources) {
      const was = sourceVersion.get(source.id)
      if (was === undefined || versionAtLeast(was, at)) sourceVersion.set(source.id, snapshot.version)
    }
  }
  for (const snapshot of own) {
    for (const { id, version } of snapshot.sources) if (version && parseVersion(version)) sourceVersion.set(id, version)
  }
  const seen = new Set<string>()
  for (const screen of ledger) {
    const problem = (text: string) => problems.push(`screen ${screen.id}: ${text}`)
    if (seen.has(screen.id)) problem('listed twice')
    seen.add(screen.id)
    // A ledger typo must surface as a problem: a since that does not parse is never compared, so it cannot pass.
    const since = parseVersion(screen.since)
    if (!since) problem(`since "${screen.since}" is not a version`)
    const { outcome } = screen
    if ('open' in outcome) {
      if (since && !versionAtLeast(baseline, since)) problem(`open, but since ${screen.since} is above the baseline ${baseline}`)
      if (!/^#\d+$/.test(outcome.open)) problem(`open names no item (#<digits>): "${outcome.open}"`)
      // Open is the baseline's own state: a source the baseline did not have needs an outcome, and open is none.
      for (const id of screen.sources) {
        if (base && known.has(id) && !grandfathered.has(id)) problem(`open, but source ${id} is new since the baseline ${baseline}`)
      }
    } else if ('read' in outcome) {
      if (outcome.captures.length === 0) problem(`reads as ${outcome.read} with no capture`)
      for (const capture of outcome.captures) {
        // The file's name is the one place the check can hold a stated version to: an old capture stated newer would
        // pass for a newer screen.
        const named = parseVersion(capture.file.slice(capture.file.lastIndexOf('/') + 1))?.join('.')
        if (!parseVersion(capture.version)) problem(`capture ${label(capture)} "${capture.version}" is not a version`)
        else if (named && named !== parseVersion(capture.version)!.join('.')) {
          problem(`capture ${label(capture)} is from ${capture.version}, but its name says ${named}`)
        } else if (since && !versionAtLeast(capture.version, since)) {
          problem(`capture ${label(capture)} is from ${capture.version}, before since ${screen.since}`)
        }
        const result = read(engine, capture, outcome.read)
        if (result === 'missing') problem(`capture ${label(capture)} is missing`)
        else if (result === 'misread') problem(`capture ${label(capture)} does not read as ${outcome.read}`)
      }
      if ('fromSource' in outcome && outcome.fromSource.trim() === '') problem('fromSource names no source')
      // A screen's older capture shows only the sources it already had: each new one needs a capture of its own.
      for (const id of screen.sources) {
        const from = sourceVersion.get(id)
        const at = parseVersion(from ?? null)
        if (!base || grandfathered.has(id) || !at) continue
        if (!outcome.captures.some((capture) => versionAtLeast(capture.version, at))) {
          problem(`source ${id} is from ${from}, but no capture is at or after it`)
        }
      }
    } else if (outcome.notAWait.trim() === '') problem('notAWait gives no reason')
    for (const id of screen.sources) {
      if (!known.has(id)) problem(`source ${id} is in no ${engine} snapshot`)
    }
  }
  return problems
}
