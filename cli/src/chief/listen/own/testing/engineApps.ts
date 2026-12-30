/**
 * Apps at work on their own stores, for the specs of Listen's reading and for the script that tries it: the tables and the
 * rows are as each engine itself writes them. No `sqlite3` program is needed.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { DatabaseLike } from '../../../../lib/sqliteBuiltin.js'
import { fixtureStore } from '../../../../testing/fixtureStore.js'

export const NOW = 1_794_300_000_000
export const HOUR = 3_600_000
const SAMPLES = join(import.meta.dirname, '../../../../engines/openclaw/__fixtures__')
export const sample = (name: string): string => readFileSync(join(SAMPLES, `${name}.sql`), 'utf8')

/** opencode 1.18.31's tables, which Kilo has too (lib/sessionSearch/externals/opencode.spec.ts). */
const OPENCODE = `
CREATE TABLE session (id text PRIMARY KEY, title text);
CREATE TABLE message (id text PRIMARY KEY, session_id text NOT NULL, time_created integer NOT NULL, time_updated integer NOT NULL, data text NOT NULL);
CREATE TABLE part (id text PRIMARY KEY, message_id text NOT NULL, session_id text NOT NULL, time_created integer NOT NULL, time_updated integer NOT NULL, data text NOT NULL);
CREATE INDEX message_session_time_created_id_idx ON message (session_id, time_created, id);
CREATE INDEX part_message_id_id_idx ON part (message_id, id);`
/** opencode 2.0.29's, and 2.4's table for a step's parts. */
export const OPENCODE_2 = `
CREATE TABLE session_message (id text PRIMARY KEY, session_id text NOT NULL, type text NOT NULL, seq integer NOT NULL,
  time_created integer NOT NULL, time_updated integer NOT NULL, data text NOT NULL);
CREATE UNIQUE INDEX session_message_session_seq_idx ON session_message (session_id, seq);`
export const OPENCODE_24 = `CREATE TABLE session_part (message_id TEXT NOT NULL, session_id TEXT NOT NULL, ordinal INTEGER NOT NULL, type TEXT NOT NULL,
  call_id TEXT, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (message_id, ordinal));`
/** Hermes's schema 17 (externals/hermes.spec.ts). */
const HERMES = `
CREATE TABLE sessions (id TEXT PRIMARY KEY, source TEXT NOT NULL, parent_session_id TEXT, started_at REAL NOT NULL, ended_at REAL, end_reason TEXT);
CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL REFERENCES sessions(id),
  role TEXT NOT NULL, content TEXT, tool_call_id TEXT, tool_calls TEXT, tool_name TEXT, timestamp REAL NOT NULL,
  token_count INTEGER, finish_reason TEXT, reasoning TEXT, reasoning_content TEXT, reasoning_details TEXT,
  codex_reasoning_items TEXT, codex_message_items TEXT, platform_message_id TEXT, observed INTEGER DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1, compacted INTEGER NOT NULL DEFAULT 0);
CREATE INDEX idx_messages_session ON messages(session_id, timestamp);`
/** devin 3000.11.x (externals/devin.spec.ts). */
const DEVIN = `
CREATE TABLE message_nodes (row_id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, node_id INTEGER NOT NULL, parent_node_id INTEGER,
  chat_message TEXT NOT NULL, created_at INTEGER NOT NULL, metadata TEXT, UNIQUE(session_id, node_id));`

/** An app at work on its store: what it writes for each thing said, as the engine itself writes it. */
export interface App {
  readonly engine: string
  readonly path: string
  /** Two conversations' ids, in the engine's own shape. */
  readonly sessions: [string, string]
  /** Opens the store to write, making it first when it is not there. */
  open(): void
  close(): void
  sql(statement: string): void
  person(session: string, text: string, at?: number): void
  says(session: string, text: string, at?: number): void
  /** A call that asks the person, with no answer yet. */
  asks(session: string, id: string, question: string, options: string[], at?: number): void
  answers(session: string, id: string, question: string, answer: string, at?: number): void
  /** Has the store as it was made: no conversation, and its rows numbered from the start again. */
  clear(): void
}

abstract class Base implements App {
  abstract readonly engine: string
  abstract readonly path: string
  abstract readonly sessions: [string, string]
  protected abstract readonly schema: string
  protected db: DatabaseLike | null = null
  protected count = 0
  protected clock = NOW - HOUR
  open(): void {
    const isNew = !existsSync(this.path)
    this.db = fixtureStore(this.path)
    this.db.exec('PRAGMA journal_mode = WAL')
    if (isNew) { this.db.exec(`BEGIN; ${this.schema} COMMIT;`); this.made() }
  }
  protected made(): void { /* most need no more */ }
  close(): void { this.db?.close(); this.db = null }
  sql(statement: string): void { this.db!.exec(statement) }
  protected abstract readonly tables: string[]
  clear(): void {
    const isCounted = this.db!.prepare("SELECT 1 FROM sqlite_master WHERE name = 'sqlite_sequence'").all().length > 0
    this.sql(`BEGIN; ${this.tables.map((table) => `DELETE FROM ${table};`).join(' ')} ${isCounted ? 'DELETE FROM sqlite_sequence;' : ''} COMMIT;`)
  }
  run(statement: string, ...values: Array<string | number | null>): void { this.db!.prepare(statement).all(...values) }
  protected tick(at?: number): number { return at ?? (this.clock += 1_000) }
  abstract person(session: string, text: string, at?: number): void
  abstract says(session: string, text: string, at?: number): void
  abstract asks(session: string, id: string, question: string, options: string[], at?: number): void
  abstract answers(session: string, id: string, question: string, answer: string, at?: number): void
}

export class Opencode extends Base {
  readonly path: string
  readonly sessions: [string, string] = ['ses_plumtree01', 'ses_oldbridge2']
  protected readonly schema = OPENCODE
  protected readonly tables = ['part', 'message']
  private readonly asking = new Map<string, { message: string; input: unknown }>()
  constructor(dir: string, readonly engine: 'opencode' | 'kilo' = 'opencode') { super(); this.path = join(dir, `${engine}.db`) }
  message(session: string, role: string, at: number, more: Record<string, unknown> = {}): string {
    const id = `msg_${String(++this.count).padStart(4, '0')}`
    this.run('INSERT INTO message (id, session_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?)', id, session, at, at, JSON.stringify({ role, time: { created: at }, ...more }))
    return id
  }
  part(message: string, session: string, at: number, data: Record<string, unknown>): string {
    const id = `prt_${String(++this.count).padStart(4, '0')}`
    this.run('INSERT INTO part (id, message_id, session_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?)', id, message, session, at, at, JSON.stringify(data))
    return id
  }
  fill(part: string, data: Record<string, unknown>): void { this.run('UPDATE part SET data = ? WHERE id = ?', JSON.stringify(data), part) }
  over(message: string, session: string, at: number, reason = 'stop'): void {
    this.part(message, session, at, { type: 'step-finish', reason })
    this.run('UPDATE message SET data = ? WHERE id = ?', JSON.stringify({ role: 'assistant', time: { created: at, completed: at }, finish: reason }), message)
  }
  person(session: string, text: string, at?: number): void {
    const when = this.tick(at)
    // Two writes, as OpenCode makes them: the row is there for a moment with no words.
    this.part(this.message(session, 'user', when), session, when, { type: 'text', text })
  }
  says(session: string, text: string, at?: number): void {
    const when = this.tick(at), id = this.message(session, 'assistant', when), part = this.part(id, session, when, { type: 'text', text: '', time: { start: when } })
    this.fill(part, { type: 'text', text, time: { start: when, end: when } })
    this.over(id, session, when)
  }
  asks(session: string, id: string, question: string, options: string[], at?: number): void {
    const when = this.tick(at), message = this.message(session, 'assistant', when)
    const input = { questions: [{ question, header: 'Q', options: options.map((label) => ({ label, description: '' })) }] }
    const part = this.part(message, session, when, { type: 'tool', tool: 'question', callID: id, state: { status: 'pending', input: {} } })
    this.fill(part, { type: 'tool', tool: 'question', callID: id, state: { status: 'running', input, time: { start: when } } })
    this.asking.set(id, { message: `${message} ${part}`, input })
  }
  answers(session: string, id: string, question: string, answer: string, at?: number): void {
    const when = this.tick(at), { message: ids, input } = this.asking.get(id)!, [message, part] = ids.split(' ')
    const output = `User has answered your questions: "${question}"="${answer}". You can now continue with the user's answers in mind.`
    this.fill(part, { type: 'tool', tool: 'question', callID: id, state: { status: 'completed', input, output, time: { start: when, end: when } } })
    this.over(message, session, when, 'tool-calls')
  }
}

/** OpenCode 2: a row a step, written again in place while the model works. */
export class Opencode2 extends Base {
  readonly engine = 'opencode'
  readonly path: string
  readonly sessions: [string, string] = ['ses_plumtree01', 'ses_oldbridge2']
  protected readonly schema = OPENCODE_2
  protected readonly tables = ['session_message']
  private readonly asking = new Map<string, { row: string; item: Record<string, unknown> }>()
  constructor(dir: string) { super(); this.path = join(dir, 'opencode.db') }
  row(session: string, type: string, at: number, data: Record<string, unknown>): string {
    const id = `msg_${String(++this.count).padStart(4, '0')}`
    this.run('INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?)', id, session, type, this.count, at, at, JSON.stringify(data))
    return id
  }
  set(row: string, data: Record<string, unknown>): void { this.run('UPDATE session_message SET data = ? WHERE id = ?', JSON.stringify(data), row) }
  person(session: string, text: string, at?: number): void { this.row(session, 'user', this.tick(at), { text }) }
  says(session: string, text: string, at?: number): void {
    const when = this.tick(at), id = this.row(session, 'assistant', when, { content: [] })
    this.set(id, { content: [{ type: 'text', text: text.slice(0, 3) }] })
    this.set(id, { content: [{ type: 'text', text }], finish: 'stop', time: { created: when, completed: when } })
    this.row(session, 'idle', when, { outcome: 'succeeded' })
  }
  asks(session: string, id: string, question: string, options: string[], at?: number): void {
    const item = { type: 'tool', id, name: 'question', state: { status: 'running', input: { questions: [{ question, options: options.map((label) => ({ label })) }] } } }
    this.asking.set(id, { row: this.row(session, 'assistant', this.tick(at), { content: [item], finish: 'tool-calls' }), item })
  }
  answers(_session: string, id: string, question: string, answer: string): void {
    const { row, item } = this.asking.get(id)!
    this.set(row, { finish: 'tool-calls', content: [{ ...item, state: { ...item.state as object, status: 'completed',
      content: [{ type: 'text', text: `User has answered your questions: "${question}"="${answer}". You can now continue.` }] } }] })
  }
}

export class Hermes extends Base {
  readonly engine = 'hermes'
  readonly path: string
  readonly sessions: [string, string] = ['20261110_080000_a1b2c3', '20261110_090000_d4e5f6']
  protected readonly schema = HERMES
  protected readonly tables = ['messages']
  constructor(dir: string) { super(); this.path = join(dir, 'state.db') }
  protected made(): void { for (const id of this.sessions) this.run("INSERT INTO sessions (id, source, started_at) VALUES (?, 'cli', 1)", id) }
  row(session: string, role: string, at: number, content: string, more: Record<string, string | null> = {}): void {
    this.run('INSERT INTO messages (session_id, role, content, timestamp, tool_calls, tool_call_id, tool_name, finish_reason) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      session, role, content, at / 1000, more.calls ?? null, more.id ?? null, more.tool ?? null, more.finish ?? null)
  }
  person(session: string, text: string, at?: number): void { this.row(session, 'user', this.tick(at), text) }
  says(session: string, text: string, at?: number): void { this.row(session, 'assistant', this.tick(at), text, { finish: 'stop' }) }
  calls(session: string, calls: Array<[id: string, name: string, input: unknown]>, at?: number): void {
    this.row(session, 'assistant', this.tick(at), '', { finish: 'tool_calls', calls: JSON.stringify(calls.map(([id, name, input]) => ({ id, function: { name, arguments: JSON.stringify(input) } }))) })
  }
  result(session: string, id: string, tool: string, value: unknown, at?: number): void { this.row(session, 'tool', this.tick(at), JSON.stringify(value), { id, tool }) }
  asks(session: string, id: string, question: string, choices: string[], at?: number): void { this.calls(session, [[id, 'clarify', { question, choices }]], at) }
  answers(session: string, id: string, question: string, answer: string, at?: number): void { this.result(session, id, 'clarify', { question, user_response: answer }, at) }
}

export class Devin extends Base {
  readonly engine = 'devin'
  readonly path: string
  readonly sessions: [string, string] = ['brisk-otter', 'quiet-heron']
  protected readonly schema = DEVIN
  protected readonly tables = ['message_nodes']
  constructor(dir: string) { super(); this.path = join(dir, 'sessions.db') }
  row(session: string, message: Record<string, unknown>, at: number): void {
    this.run('INSERT INTO message_nodes (session_id, node_id, chat_message, created_at) VALUES (?, ?, ?, ?)', session, ++this.count,
      JSON.stringify({ message_id: `node-${this.count}`, ...message, metadata: { created_at: new Date(at).toISOString(), ...message.metadata as object } }), Math.floor(at / 1000))
  }
  /** Each inference has the whole chain written again, as new rows. */
  again(session: string): void {
    this.run(`INSERT INTO message_nodes (session_id, node_id, chat_message, created_at)
      SELECT session_id, node_id + 1000 * (1 + (SELECT max(node_id) / 1000 FROM message_nodes)), chat_message, ? FROM message_nodes WHERE session_id = ? AND node_id < 1000 ORDER BY row_id`, Math.floor(this.tick() / 1000), session)
  }
  person(session: string, text: string, at?: number): void { this.row(session, { role: 'user', content: text }, this.tick(at)) }
  says(session: string, text: string, at?: number): void { this.row(session, { role: 'assistant', content: text, metadata: { finish_reason: 'stop' } }, this.tick(at)) }
  asks(session: string, id: string, question: string, options: string[], at?: number): void {
    this.row(session, { role: 'assistant', content: '', metadata: { finish_reason: 'tool_calls' },
      tool_calls: [{ id, name: 'ask_user_question', arguments: { questions: [{ question, options: options.map((label) => ({ label })) }] } }] }, this.tick(at))
  }
  answers(session: string, id: string, question: string, answer: string, at?: number): void {
    this.row(session, { role: 'tool', tool_call_id: id, content: JSON.stringify({ answers: { [question]: answer } }) }, this.tick(at))
  }
}

export class Openclaw extends Base {
  readonly engine = 'openclaw'
  readonly path: string
  readonly sessions: [string, string] = ['agent:main:plumtree', 'agent:main:oldbridge']
  protected readonly schema = sample('schema')
  protected readonly tables = ['session_transcript_active_events', 'transcript_events']
  private readonly windows = new Map<string, string>()
  constructor(dir: string) { super(); this.path = join(dir, 'openclaw-agent.sqlite') }
  window(session: string, previous: string | null = null): string {
    const id = `window-${++this.count}`
    this.windows.set(session, id)
    this.run('INSERT INTO session_nodes (session_key, current_session_id, entry_json, updated_at) VALUES (?, ?, \'{}\', 1) ON CONFLICT (session_key) DO UPDATE SET current_session_id = excluded.current_session_id', session, id)
    this.run('INSERT INTO session_windows (session_id, session_key, previous_session_id, created_at, updated_at) VALUES (?, ?, ?, 1, 1)', id, session, previous)
    return id
  }
  row(session: string, record: Record<string, unknown>, at: number): void {
    if (!this.windows.has(session)) this.window(session)
    const window = this.windows.get(session)!
    const seq = Number(this.db!.prepare('SELECT coalesce(max(seq) + 1, 0) AS seq FROM transcript_events WHERE session_id = ?').all(window)[0].seq)
    this.sql('BEGIN')
    this.run('INSERT INTO transcript_events (session_id, seq, event_json, created_at) VALUES (?, ?, ?, ?)', window, seq,
      JSON.stringify({ id: `event-${++this.count}`, timestamp: new Date(at).toISOString(), ...record }), at)
    this.run('INSERT INTO session_transcript_active_events (session_id, active_position, event_seq) VALUES (?, ?, ?)', window, seq, seq)
    this.sql('COMMIT')
  }
  message(session: string, message: Record<string, unknown>, at?: number): void { this.row(session, { type: 'message', message }, this.tick(at)) }
  person(session: string, text: string, at?: number): void { this.message(session, { role: 'user', content: text }, at) }
  says(session: string, text: string, at?: number): void { this.message(session, { role: 'assistant', content: [{ type: 'text', text }], stopReason: 'stop' }, at) }
  asks(session: string, id: string, question: string, options: string[], at?: number): void {
    this.message(session, { role: 'assistant', stopReason: 'toolUse', content: [{ type: 'toolCall', id, name: 'AskUserQuestion', arguments: { questions: [{ question, options: options.map((label) => ({ label })) }] } }] }, at)
  }
  answers(session: string, id: string, question: string, answer: string, at?: number): void {
    this.message(session, { role: 'toolResult', toolCallId: id, content: [{ type: 'text', text: JSON.stringify({ answers: { [question]: answer } }) }] }, at)
  }
}

export const APPS: Array<[string, (dir: string) => App]> = [
  ['OpenCode', (dir) => new Opencode(dir)], ['OpenCode 2', (dir) => new Opencode2(dir)], ['Kilo', (dir) => new Opencode(dir, 'kilo')],
  ['Hermes', (dir) => new Hermes(dir)], ['Devin', (dir) => new Devin(dir)], ['OpenClaw', (dir) => new Openclaw(dir)],
]
