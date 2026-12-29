// The waiting screens check (#5625): a Claude Code or Codex version counts as verified only when every screen its own
// sources add that can wait on the person has an outcome here, and every outcome holds.
// Spec: docs/plans/2026-12-17-version-gate-waiting-screens-design.md.
import type { PersonDialog } from '../facets/screen.js'

export type Engine = 'claude' | 'codex'

/** What Harness reads a screen as: a reading of the engine's `screen.inspect`, or a quota or capacity stop. */
export type Kind = 'question' | 'permission' | 'queued' | 'quota' | PersonDialog

/**
 * A capture Harness's reader runs on, kept where it is today. `file` is a repo path under `cli/src`; `export` and
 * `key` name one entry of a fixture module. `version` is the vendor version it was taken on, stated from the file's
 * name, its README, its module's doc or the version it shows, never guessed.
 */
export type Capture =
  | { file: string; version: string }
  | { file: string; export: string; key?: string; version: string }

/**
 * A screen's one outcome: read as `Kind` on each capture; read from the vendor path `fromSource` when no fake account
 * reaches it; the reason it never waits on the person; or still open on its item ('#<item>'), allowed only for a
 * screen whose `since` is at or before the engine's baseline.
 */
export type Outcome =
  | { read: Kind; captures: readonly Capture[] }
  | { read: Kind; fromSource: string; captures: readonly Capture[] }
  | { notAWait: string }
  | { open: string }

/** One waiting screen, as Harness names it, in an engine's ledger. A screen maps one or more sources. */
export interface Screen {
  id: string
  since: string
  sources: readonly string[]
  /** The words its reader knows it by, one per wording the vendor has used: a new version holds one of them, or draws the
   *  screen in words nobody reads (#6250). */
  words?: readonly string[]
  outcome: Outcome
}

/**
 * One thing in a vendor's own sources that can draw a screen waiting on the person, as the lister finds it. Its id
 * is stable across versions.
 */
export interface Source {
  id: string
  version?: string
  where: string
  text: string
}

/** The lister's output for one engine at one version, committed as a fixture. */
export interface Snapshot {
  engine: Engine
  version: string
  vendorRef: string
  sources: readonly Source[]
}

export type CaptureRead = 'reads' | 'misread' | 'missing'

export type ReadCapture = (engine: Engine, capture: Capture, kind: Kind) => CaptureRead

/**
 * The baseline: the versions the check grandfathers, one per engine, today's verified versions. It never moves up: a
 * raise of a verified version above it is what the check bites on, so every source a later version adds needs an
 * outcome.
 */
export const WAITING_SCREENS_BASELINE: Readonly<Record<Engine, string>> = { claude: '2.1.351', codex: '0.174.0' }
