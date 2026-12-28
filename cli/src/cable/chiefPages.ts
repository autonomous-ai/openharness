import type { Daemon } from '../agentClient/daemon.js'
import { cutText } from '../lib/cleanText.js'
import type { TailRow } from '../lib/sessionSearch/store.js'
import { askKind } from '../lib/sessionSearch/turns.js'
import { personalPrompt } from './chiefPrompts.js'
import { readableSession, type Passage } from './chiefThreads.js'
import { observedAgentId } from './hosts/observed.js'
import type { PlayerSession } from './playerLibrary.js'

const PAGE_LIMIT = 4
const ROW_LIMIT = 48
const CATALOG_LIMIT = 16
type Cursor = { session: string; turn: number }
type Pages = Cursor & { passages: (Passage & { turn: number })[]; partial: boolean }
type RecordFields = Record<string, unknown>
type Row = TailRow & RecordFields

function validTurn(turn: number) {
  return Number.isSafeInteger(turn) && turn >= 0
}

function visible(row: Row) {
  return !row.hidden && !row.isMeta && !row.injected && row.visible !== false && row.role === undefined && row.type === undefined &&
    (row.visibility === undefined || row.visibility === 'public')
}

// A delivery can include the whole roster before its header. Keep only what the
// teammate wrote. A harness can also receive its first task from another agent.
function prompt(row: Row): Passage | undefined {
  if (!visible(row) || typeof row.ask !== 'string') return
  const ask = row.ask.slice(0, 8192).trimStart()
  const peer = /(?:^|\n)\[m[0-9a-z]{7} from [^\r\n]{1,640} · [^\r\n]{1,128} · [^\r\n]{1,640}\]\s*\n/i.exec(ask)
    ?? /^\[from [^\r\n]{1,1024}, the (?:agent|harness) that started you(?:: more work)?\. It reads your answer itself\.\]\s*\n/i.exec(ask)
  const text = peer ? ask.slice(peer.index + peer[0].length) : ask
  if (personalPrompt(text) && askKind(text) === 'person') return { role: peer ? 'teammate' : 'request', text }
}

// The caller opens this line on the agent's machine. A saved cursor is only a
// position in a conversation, never evidence that the agent still owns it.
export async function readPages(client: Pick<Daemon, 'request'>, agent: PlayerSession, signal: AbortSignal,
  clean: (s: string, n: number) => string, target?: Cursor | { active: string }, appSession?: string): Promise<Pages | undefined> {
  const { id, machineId, engine } = agent
  if (signal.aborted || !readableSession(agent) || !engine || ('machineId' in client && client.machineId !== machineId)) return
  const app = appSession !== undefined
  const matches = (row: RecordFields) => (row.machineId === undefined || row.machineId === machineId) &&
    (row.engine === undefined || row.engine === engine) && (row.agentId === undefined || row.agentId === (app ? '' : id))

  let cancel!: () => void
  const stopped = new Promise<undefined>(resolve => { cancel = () => resolve(undefined) })
  signal.addEventListener('abort', cancel, { once: true })
  async function get(type: string, payload: RecordFields) {
    try {
      signal.throwIfAborted()
      const reply = await Promise.race([client.request(type, payload, 1500), stopped])
      if (reply && !signal.aborted && !reply.error) return reply
    } catch (error) {
      // The thread reader clears the entire journal on sign-out.
      if (!signal.aborted && (error as NodeJS.ErrnoException)?.code === 'NOT_SIGNED_IN') throw error
    }
  }
  async function bound(): Promise<string | undefined> {
    const reply = await get('sessions_list', { agentId: id })
    if (!reply || !matches(reply) || !Array.isArray(reply.sessions) || reply.sessions.length !== 1) return
    const entry = reply.sessions[0]
    if (target && 'active' in target && (entry?.active === false || entry?.id !== target.active)) return
    if (typeof entry?.id === 'string' && matches(entry)) return entry.id
  }

  try {
    const session = app ? appSession : await bound()
    if (!session || session.length > 200 || /[\s\x00-\x1f\x7f]/.test(session)) return
    const pages: Pages = { session, turn: -1, partial: false, passages: [] }
    if (app) {
      if (observedAgentId(engine, session) !== id) return
    } else {
      // The catalog is ordered by session id. Seek straight to its prefix, never
      // walk the catalog or pick a newer result left by a previous binding.
      const page = await get('session_search', { catalogAfter: session.slice(0, -1), limit: CATALOG_LIMIT })
      if (page?.catalog !== true || !matches(page) || !Array.isArray(page.hits) || page.hits.length > CATALOG_LIMIT) return
      const hits = page.hits.filter(hit => hit?.sessionId === session)
      const hit = hits[0]
      if (hits.length !== 1 || hit.agentId !== id || hit.engine !== engine || hit.external || !matches(hit)) return
      pages.partial = page.ready === false
    }

    const rows: Row[] = []
    let last: Row | undefined
    let first: Row | undefined
    const previous = target && 'turn' in target ? target : undefined
    let overlap = previous?.session === session && validTurn(previous.turn) ? previous.turn : undefined
    let beforeTurn: number | undefined
    for (let i = 0; i < PAGE_LIMIT; i++) {
      const before: number | undefined = beforeTurn
      const opening = before !== undefined && overlap === undefined
      const page = await get('session_tail', { sessionId: session, maxChars: opening ? 64000 : 12000,
        ...(before === undefined ? {} : { beforeTurn: before }) })
      if (!page) { pages.partial = true; break }
      if (!matches(page) || page.sessionId !== session ||
          (app ? !page.external || typeof page.external !== 'object' || Array.isArray(page.external) : !!page.external)) return
      if (!Array.isArray(page.rows) || (!opening && !page.rows.length)) { pages.partial = true; break }
      const batch = page.rows.slice(opening ? -ROW_LIMIT : rows.length - ROW_LIMIT) as Row[]
      if (!batch.every((r, n) => validTurn(r?.turn) && (!n || r.turn > batch[n - 1].turn) &&
          (before === undefined || r.turn < before))) { pages.partial = true; break }
      const more = page.hasMore === true || page.rows.length > batch.length
      if (opening) {
        const goal = batch.find(r => prompt(r)?.role === 'request')
        if (goal) first = goal
        // Empty turns leave holes in the index. Widen the opening if we
        // reached its start without finding a human request.
        if (more && batch.length) beforeTurn = batch[0].turn
        else if (!first && before < rows[0].turn) beforeTurn = Math.min(rows[0].turn, before * 2)
        else break
        continue
      }
      const oldest = batch[0].turn
      rows.unshift(...batch)
      if (i === 0) {
        pages.turn = batch.at(-1)!.turn
        if (overlap !== undefined && overlap > pages.turn) { pages.partial = true; overlap = undefined }
        const ask = page.lastAsk as Row | undefined
        if (ask && validTurn(ask.turn) && ask.turn < oldest) last = ask
      }
      if (!more) break
      if (overlap === undefined) {
        pages.partial = true
        // Turn numbers begin at zero. Jump over the middle, allowing for
        // tool continuations and routed messages before the first person.
        beforeTurn = Math.min(oldest, 8)
      } else {
        if (oldest <= overlap || rows.length >= ROW_LIMIT) break
        beforeTurn = oldest
      }
    }
    if (pages.turn < 0 || signal.aborted || (!app && await bound() !== session)) return
    if (overlap !== undefined && !rows.some(row => row.turn === overlap)) pages.partial = true

    function append(turn: number, role: Passage['role'], value: string) {
      const text = cutText(clean(value, 4097), 4096)
      for (let n = 0; n < text.length;) {
        const part = cutText(text.slice(n), 512)
        pages.passages.push({ turn, role, text: part })
        n += part.length
      }
    }
    if (last && last.turn < rows[0].turn) rows.unshift({ ...last, answer: '' })
    if (first && first.turn < rows[0].turn) rows.unshift({ ...first, answer: '' })
    for (const row of rows) {
      if (row.turn < (overlap ?? 0) || !visible(row)) continue
      const ask = prompt(row)
      if (ask) append(row.turn, ask.role, ask.text)
      const answer = typeof row.answer === 'string' && row.answer.slice(0, 16384)
      if (personalPrompt(answer)) append(row.turn, 'agent', answer)
    }
    return pages
  } finally {
    signal.removeEventListener('abort', cancel)
  }
}
