/**
 * An engine's own normalizer read as its worker's stream reads it (engines/others/streams.ts): the turn and the turn
 * identity the core is given, moved by the stream's own rule (`turnMoved`), and the turn calls the core makes of it.
 * Each engine with a Stop rule proves its `oneTurnIdentity` with it (engines/<engine>/turnIdentity.spec.ts).
 */
import type { LiveEvent } from '../engines/kit/events.js'
import { turnMoved } from '../engines/others/streams.js'

/** What an engine's normalizer, or its store reader's turn state, does with one record of its own. */
export interface ReadsTurns<R> {
  readonly turnOpen: boolean
  ingest(record: R): LiveEvent[]
  closeTurn(): LiveEvent[] | void
  openTurn?(text?: string): LiveEvent[]
}

export function streamTurn<R = string>(normalizer: ReadsTurns<R>) {
  let revision = 0, wasOpen = normalizer.turnOpen
  // Each record its own frame, as a tail hands them on: the finest a stream moves its identity at.
  const moved = (events: LiveEvent[]): LiveEvent[] => {
    if (turnMoved(wasOpen, normalizer.turnOpen, events)) revision++
    wasOpen = normalizer.turnOpen
    return events
  }
  return {
    get turnOpen(): boolean { return normalizer.turnOpen },
    get turn() { return { identity: `turn-${revision}`, turnOpen: normalizer.turnOpen } },
    read: (record: R): LiveEvent[] => moved(normalizer.ingest(record)),
    /** Command Code's: its PreToolUse, or a message the core typed (core/input.ts). */
    openTurn: (text?: string): LiveEvent[] => moved(normalizer.openTurn?.(text) ?? []),
    /** A Stop's close. */
    closeTurn: (): LiveEvent[] => moved(normalizer.closeTurn() ?? []),
  }
}

export type StreamTurn<R = string> = ReturnType<typeof streamTurn<R>>

/** How many turn identities the stream showed open over each engine turn of [turns] (its records from its prompt on),
 *  each opened by [open] first, as the core opens it, and closed by its Stop before the next. One each is "one identity
 *  for a turn"; none is a turn that never opened. */
export function identitiesPerTurn<R>(stream: StreamTurn<R>, turns: R[][], open: (stream: StreamTurn<R>) => void = () => {}): number[] {
  return turns.map(records => {
    const seen = new Set<string>()
    const look = (): void => { if (stream.turnOpen) seen.add(stream.turn.identity) }
    open(stream)
    look()
    for (const record of records) { stream.read(record); look() }
    stream.closeTurn()
    return seen.size
  })
}
