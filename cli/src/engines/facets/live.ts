import type { AttachRules } from '../../lib/attachTranscript.js'
import type { RegisteredSession } from '../../lib/registry.js'
import type { RuntimeField } from './runtime.js'
import type { LiveEvent } from '../kit/events.js'

/** A value, not an engine's mutable parser state. Identity changes with both parser and turn. */
export interface LiveTurn {
  readonly identity: string
  readonly turnOpen: boolean
  readonly continued: boolean
  /** When the engine wrote the record that opened this turn (its own timestamp), epoch ms: a Stop hook it ran
   *  before then is about an earlier turn (kit/stopHook.ts). Absent when the record or the engine does not say. */
  readonly openedAt?: number
  /** Its end was read, and says that it was cut. */
  readonly aborted?: true
  /** Which asking an approval or a question drawn now is, the same in a reader started again (kit/turnAsking.ts).
   *  Absent when the engine's records do not tell. */
  readonly asking?: string
  /** The one call open in that asking, by its id. Absent with none open, or no asking told. */
  readonly call?: string
  /** That call is a question of the model's own to the person. Only Claude Code's reader says it. */
  readonly question?: true
  /** The commands of the calls open in this turn, each to its letter; null where that isn't known (kit/questionPane.ts
   *  `besideRecord`). Content: kept in memory, never logged. Absent when the engine's reader doesn't say them. */
  readonly commands?: readonly string[] | null
}

export interface LiveRead {
  events: LiveEvent[]
  /** Announced before this record's events, which may include its turn end. */
  failure?: string
  /** When the engine wrote this record (its own `timestamp`), epoch ms. Absent when it says none. */
  at?: number
  /** This record is the engine's own word that its turn is over, and no Stop follows it: Claude Code's `turn_duration`,
   *  its interrupt with no turn open here (it has no events), and every Codex end, whose Stop runs before the end is
   *  written. */
  over?: true
}

/** Core's observation and explicit closure authority; the implementation may live in a worker. */
export interface LiveState {
  /** The binding this parser interprets. A session id reused by another engine needs a fresh parser. */
  readonly engine: string
  readonly turnOpen: boolean
  snapshot(): LiveTurn
  closeTurn(reason: 'cancel' | 'abandoned' | 'hook'): void
}

/** Stateful interpretation owned by an engine. Core never edits a parser's fields. */
export interface LiveParser extends LiveState {
  ingest(line: string): LiveRead
  windowStart(offset: number): void
}

export interface EngineLive {
  create(session: Pick<RegisteredSession, 'engine' | 'codexHome'>): LiveParser
  /** Absent for the legacy fallback that folds its whole, bounded file. */
  attachRules?(fields: (line: string) => readonly RuntimeField[]): AttachRules
}

export type LiveFor = (engine: string) => EngineLive | undefined
