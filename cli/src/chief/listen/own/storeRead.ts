/**
 * One conversation of an engine's store, read on from its place: what was said since, each with the place it ends at.
 *
 * A read asks first which rows came, when, and how long they are, and then reads those that are not too long, in pages
 * (sqlitePage.ts), and has the engine's own history function turn them, so a message is the same as in the engine's whole
 * history. The engines' own readers do not serve here: they read on to the end, past a row too long or
 * broken with the conversation's first letters or a hash of its name in the log (`oversizeRow`, `sid`), answer nothing both for no news and for a store that
 * is locked, and OpenCode's asks only once a minute whether an upgrade added a table.
 *
 * Two kinds of store. OpenCode and Kilo (storeMessages.ts) fill a message in after its row was written, so the place stays before a message
 * until its step is over, and holds which of its parts were told. Hermes, Devin (storeRows.ts) and OpenClaw (storeOpenclaw.ts) write a row whole; there the
 * place is the last row told, and where the oldest call with no result yet is, to be read again without telling. Their
 * rows are numbered, and a store put back or made anew numbers other rows the same: the last row met is looked at first,
 * and where it is another one, the last day is read again and only what is later than what was told is told.
 */
import { devinMessagesToEvents } from '../../../engines/devin/normalizer.js'
import { hermesMessagesToEvents } from '../../../engines/hermes/normalizer.js'
import { kiloMessagesToEvents } from '../../../engines/kilo/normalizer.js'
import { openclawMessagesToEvents } from '../../../engines/openclaw/normalizer.js'
import { opencodeMessagesToEvents } from '../../../engines/opencode/normalizer.js'
import type { Changed, LeftOut, StoreReader } from './storeAsk.js'
import { messagesChanged, messagesReader } from './storeMessages.js'
import { inHeartbeat, isSystems, openclawChanged, openclawRows } from './storeOpenclaw.js'
import { DEVIN, devinRows, HERMES, hermesRows, numberedChanged, rowsReader } from './storeRows.js'
import type { StoreConversation } from './types.js'

export type { Changed, Read, StoreReader } from './storeAsk.js'

export function storeReader(one: StoreConversation, now: () => number, log: (line: string) => void): StoreReader | null {
  const left: LeftOut = (count, why) => { if (count) log(`${one.engine} · ${count} rows left out: ${why}`) }
  switch (one.engine) {
    case 'opencode': return messagesReader(one, now, left, opencodeMessagesToEvents)
    case 'kilo': return messagesReader(one, now, left, kiloMessagesToEvents)
    case 'hermes': return { session: one.session, read: rowsReader(now, hermesRows(one, now, left), hermesMessagesToEvents) }
    case 'devin': return { session: one.session, read: rowsReader(now, devinRows(one, now, left), devinMessagesToEvents) }
    case 'openclaw': return { session: one.session, read: rowsReader(now, openclawRows(one, now, left), openclawMessagesToEvents, inHeartbeat, isSystems) }
    default: return null
  }
}

/** Which conversations of a store changed, asked once for all that are followed in it. */
export function storeChanged(engine: string, db: string): Changed {
  switch (engine) {
    case 'hermes': return numberedChanged(db, HERMES)
    case 'devin': return numberedChanged(db, DEVIN)
    case 'openclaw': return openclawChanged(db)
    default: return messagesChanged(db, engine)
  }
}
