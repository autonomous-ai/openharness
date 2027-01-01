/**
 * What the person answered in every session of Claude Code and Codex that lies on this computer, in Harness or from long before it
 * (devices/harness-pro/docs/decision-model.md, "How it builds itself"): what the agent had said last, what they then wrote themselves, and what they chose on an
 * agent's own form. Whatever a program, a schedule or another agent wrote is left out, by rules that were found on 33,000 prompts of one person. So is what was
 * typed while a guest held control of an agent here: a session does not tell the two apart, and Share alone knows when that was (sharing/controlHistory.ts).
 *
 * The files themselves are read, as the search index has a third of them (2026-12-30), and the index for a Harness agent's sessions whose file is gone: Claude
 * Code deletes one after a month.
 *
 * A page is the newest answers before a time, whichever session they are in. Sessions go on, are copied and are packed while somebody pages; the time of an answer
 * stays. Each is read once, the one that ended last first, and only as far back as a page needs: a megabyte at a time, with a rest after each, and none while the
 * person talks with Chief. Of an answer their own words are kept meanwhile, and of the agent's only where they stand.
 */
import { createHash } from 'node:crypto'
import { readdir, realpath, stat, type FileHandle } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { pipeline } from 'node:stream'
import { createZstdDecompress } from 'node:zlib'
import { openTranscript } from '../../engines/kit/transcriptOpen.js'
import { errorKind } from '../../lib/log.js'
import { SESSION_SEARCH_FILE, SessionSearchStore } from '../../lib/sessionSearch/store.js'
import { forEachLine, type LineSource } from '../../lib/transcriptLines.js'
import { CONTROL_HISTORY_FILE, controlHolds, HISTORY_KEEP_MS } from '../../sharing/controlHistory.js'
import { authorOf } from '../listen/authors.js'
import { redact } from '../listen/redact.js'
import type { Log, PastAnswer } from '../types.js'

/** An agent asks at the end of what it says. */
export const SAID_LETTERS = 2_500
export const BEGAN_LETTERS = 400
/** So much of what the agent told before their words is looked at, and what they wrote in between: they write while it works, and mostly do not answer its latest line. */
export const TOLD = 8
/** Longer words are a text that was handed on, not an answer. */
const WORDS_LETTERS = 1_500
/** What the relay takes in one answer, packed (chief/shared/share.ts PACK_BYTES), with room to spare. */
const PAGE_LETTERS = 180_000
/** The answers kept of one session, the newest. */
const ROWS_MAX = 5_000
/** The same words so often in one day are a timer's or a script's, or went to everybody, but for short ones, which people say often. */
const OFTEN = 3
const SHORT_LETTERS = 60
/** So close to a guest's taking control or letting it go, words may be either's. */
const HANDS_CHANGE_MS = 2_000
/** Nobody reads what an agent ends with and answers it as soon: such words were typed while it still worked. The 22 that had waited in 218 sessions, up to 47 s,
 *  all came within one second (2026-12-30). */
const WAITED_MS = 5_000
/** After each piece it rests so many times as long as that took. All of one Mac, 7 GB, took a sixth of a core for 46 s (2026-12-30). */
const RESTS = 9
const REST_MAX_MS = 1_000
/** Whoever asks waits no longer. It reads on meanwhile, so that it is there when they ask again. */
const WAIT_MS = 10_000
/** Nobody asked for so long: what is kept is let go. */
const IDLE_MS = 60 * 60_000

// ── whose words they are ──────────────────────────────────────────────────────────────────────────────────────────────

/** No word of the person's: a tool's, a hook's, a timer's, an engine's. */
const PROGRAMS = /^\s*(?:<(?:task-notification|command-name|command-message|local-command|system-reminder|bash-|user-memory|teammate|persisted|fork-|agent-|environment_context|user_instructions|INSTRUCTIONS|turn_aborted|permissions|skill|ide_|hook)|\[(?:Request interrupted|m[a-z0-9]{7} from |SYSTEM NOTIFICATION|Image: source|harness)|Caveat: |This session is being continued|Stop hook feedback|Base directory for this skill|# AGENTS\.md|<<autonomous|Another Claude session|Continue from where you left off|\S+ hook )/i
/** Another agent's, Harness's own, or a command to the engine. */
const OTHERS = /^\s*(?:<pasted_content[^>]*>\s*)?\[(?:Harness\]|from [^\]]* · |[a-z0-9]{6,9} from )|^\s*\d{1,2}:\d\d:\d\d |^\s*\/[a-z][\w:-]*(?:\s|$)|^\s*(?:You are participating in a shared Super Tab|In the project chat of |A decision asked in this conversation|On GitHub, \S+ |Harness updated your |Harness, \d\d?:\d\d|You hold \S+#\d+|From [A-Z][\w .-]{0,30} \([^)\n]{1,60}\)[:,]|Context handoff: you are taking over|Still on [^\n]{1,200}\. Go on\.|Your dial notice below )/
/** Chief's: what it took in their name, and an idea of its own that they said yes to. */
const CHIEFS = /, given for me by Chief\.\s*$|\n\nThat is Chief's idea, and I said yes to it: "|^I said yes to this idea of Chief's: "/
/** What they put there and did not write. */
const PASTES = /<pasted_content[^>]*>[\s\S]*?(?:<\/pasted_content>|$)|\[(?:\.\.\.)?(?:Pasted|Truncated) text #\d+(?: \+\d+ lines)?(?:\.\.\.)?\]|\[Image #\d+\]/g
const PASTE = '[paste]'
/** What Chief puts round their words as it hands them on (brain/deliver.ts), and Harness as they answer on a dial. */
const ALOUD = /What I said aloud to Chief: "([\s\S]*)"\s*$/
const HANDED_ON = /\n\n(?:That is my answer to|My reply to your dial notice) /

/** Keys and logins out (listen/redact.ts), and links and addresses with them: they may hold either, and say nothing of what somebody would choose. */
export const clean = (text: string): string => redact(text).replace(/https?:\/\/\S+/g, '<link>').replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, '<address>').trim()

/** Their own words of a prompt; empty where none in it are, or where it is too long to be an answer. */
export function theirs(prompt: string): string {
  if (PROGRAMS.test(prompt) || OTHERS.test(prompt) || CHIEFS.test(prompt) || prompt.includes('-----BEGIN')) return ''
  // The pastes first: what reads whose words they are takes their marks away.
  const author = authorOf(prompt.replace(PASTES, ` ${PASTE} `))
  // So long that no key or link taken out of it makes an answer of it: a file that somebody put there.
  if (author?.from !== 'person' || author.text.length > 4 * WORDS_LETTERS) return ''
  const words = clean((ALOUD.exec(author.text)?.[1] ?? author.text.split(HANDED_ON, 1)[0]!).replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, ' '))
  return words.length <= WORDS_LETTERS && words.replaceAll(PASTE, '').trim() ? words : ''
}

// ── what a line tells ─────────────────────────────────────────────────────────────────────────────────────────────────

type Json = Record<string, unknown>
/** A question of a form. [id]: the call that asked it, and [key]: what its answer goes by. */
interface Question { id: string; key: string; question: string; options: Array<{ label: string; description: string }> }
interface Line {
  at: number
  cwd?: string
  agent?: string
  /** What somebody wrote to the agent. [waited]: in line, until it was free. */
  person?: string
  waited?: true
  asks?: Question[]
  chosen?: { id: string; answers: Json }
}
interface Engine {
  /** From how a line begins: it tells nothing. Most of a session is what its tools gave, in long lines. [asked]: the forms that are open. */
  isIdle(head: string, asked: ReadonlySet<string>): boolean
  /** `others`: the whole session is a program's or another agent's. */
  tells(text: string): Line | 'others' | null
}

const record = (value: unknown): Json => (value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Json : {})
const string = (value: unknown): string => (typeof value === 'string' ? value : '')
const records = (value: unknown): Json[] => (Array.isArray(value) ? value.map(record) : [])
const parsed = (text: string): Json => { try { return record(JSON.parse(text)) } catch { return {} } }
/** The words of a message, nothing where it is what a tool gave. */
const wordsOf = (content: unknown): string => typeof content === 'string' ? content : records(content).some(({ type }) => type === 'tool_result') ? ''
  : records(content).flatMap(({ type, text }) => (['text', 'input_text', 'output_text'].includes(string(type)) ? [string(text)] : [])).join('\n')
const optionsOf = (options: unknown): Question['options'] => (Array.isArray(options) ? options : []).flatMap((option) => {
  const { label, description } = typeof option === 'string' ? { label: option, description: '' } : record(option)
  return string(label) ? [{ label: string(label), description: string(description) }] : []
})

const claude: Engine = {
  isIdle(head, asked) {
    // Each of 100,410 messages and prompts in line says so there, and of the agents' 74,552 each has one part of what it did: 62,033 of them a thought or a call
    // (one computer, 2026-12-30).
    if (!/"role":"(?:user|assistant)"|"type":"queued_command"/.test(head)) return true
    const given = /"tool_use_id":"([^"]+)"/.exec(head)?.[1], part = /"content":\[\{"type":"(\w+)"/.exec(head)?.[1]
    return given !== undefined ? !asked.has(given) : part === 'tool_use' ? !head.includes('"name":"AskUserQuestion"') : part === 'thinking' || part === 'redacted_thinking'
  },
  tells(text) {
    if (!['"type":"assistant"', '"type":"user"', '"queued_command"'].some((mark) => text.includes(mark))) return null
    const line = parsed(text), { type, toolUseResult } = line, attachment = record(line.attachment), content = record(line.message).content
    const isTheirs = ({ origin }: Json): boolean => [undefined, 'human'].includes(record(origin).kind as string | undefined)
    if (line.isSidechain || line.isMeta || line.isCompactSummary || line.entrypoint === 'sdk-cli' || !isTheirs(line) || !isTheirs(attachment)) return null
    const it = { at: Date.parse(string(line.timestamp)), cwd: string(line.cwd) }
    if (type === 'assistant') {
      const asks = records(content).filter(({ name }) => name === 'AskUserQuestion').flatMap(({ id, input }) => records(record(input).questions)
        .filter(({ multiSelect }) => !multiSelect).map(({ question, options }) => ({ id: string(id), key: string(question), question: string(question), options: optionsOf(options) })))
      return { ...it, agent: wordsOf(content), asks }
    }
    if (type === 'user') {
      return toolUseResult === undefined ? { ...it, person: wordsOf(content) }
        : { ...it, chosen: { id: string(records(content).find(({ tool_use_id }) => tool_use_id)?.tool_use_id), answers: record(record(toolUseResult).answers) } }
    }
    return attachment.type === 'queued_command' && (attachment.commandMode ?? 'prompt') === 'prompt' ? { ...it, person: wordsOf(attachment.prompt), waited: true } : null
  },
}

/** A question that does not stop Codex: its answer comes as a prompt, by the words of the question. */
const REPLY = /^\s*<send_user_message_question_reply>\s*([\s\S]*?)\s*(?:<\/send_user_message_question_reply>\s*)?$/
const codex: Engine = {
  isIdle(head, asked) {
    const [, type, its] = /"type":"(\w+)","payload":\{(?:"type":"(\w+)")?/.exec(head) ?? []
    if (type === undefined || type === 'session_meta' || type === 'turn_context') return false
    if (its === 'function_call') return !head.includes('"name":"request_user_input')
    if (its === 'function_call_output') return ![...asked].some((id) => id && head.includes(id))
    return type !== 'response_item' || its !== 'message'
  },
  tells(text) {
    const { timestamp, type, payload } = parsed(text), its = record(payload), it = { at: Date.parse(string(timestamp)) }
    if (type === 'session_meta' && (its.source === 'exec' || (its.source !== null && typeof its.source === 'object'))) return 'others'
    if (type === 'session_meta' || type === 'turn_context') return { ...it, cwd: string(its.cwd) }
    if (type !== 'response_item') return null
    if (its.type === 'message') {
      const words = wordsOf(its.content), reply = REPLY.exec(words)?.[1]
      if (its.role === 'assistant') return { ...it, agent: words }
      if (its.role !== 'user') return null
      return reply === undefined ? { ...it, person: words }
        : { ...it, chosen: { id: '', answers: Object.fromEntries(records(parsed(`{"all":${reply}}`).all).map(({ question, answer }) => [string(question), answer])) } }
    }
    if (its.type === 'function_call') {
      const isAsync = its.name === 'request_user_input_async'
      return { ...it, asks: records(parsed(string(its.arguments)).questions).map(({ id, question, title, options }) => {
        const words = string(question) || string(title)
        return { id: isAsync ? '' : string(its.call_id), key: isAsync ? words : string(id), question: words, options: optionsOf(options) }
      }) }
    }
    // One choice, and what they wrote to it.
    const answers = Object.entries(record(parsed(string(its.output)).answers)).map(([key, answer]) => [key, (record(answer).answers as unknown[] | undefined)?.map(string).join('\n').replace(/^user_note: /gm, '')])
    return { ...it, chosen: { id: string(its.call_id), answers: Object.fromEntries(answers) } }
  },
}

// ── a session ─────────────────────────────────────────────────────────────────────────────────────────────────────────

interface Session { id: string; engine: Engine; /** Null: the search index has it, its file is gone. */ path: string | null; ended: number }
/** Where in its file a line stands. */
interface Place { offset: number; length: number }
/** [spoke]: when the agent had [said] that, or asked what stands on its form. */
interface Row { at: number; said: string | Place; spoke: number; began: string; words: string; project: string; form?: PastAnswer['form'] }
/** [before]: what they wrote just before it in that session. */
interface Found { row: Row; before: Row[]; session: Session }
/** When long words were said that begin alike on one day. */
type Times = Map<string, Set<number>>

const dayOf = (at: number): string => new Date(at).toISOString().slice(0, 10)
/** What a timer's words have in common, though it counts. Undefined for short ones. */
const alike = ({ at, words }: Pick<Row, 'at' | 'words'>): string | undefined => (words.length > SHORT_LETTERS ? `${dayOf(at)} ${words.replace(/\d+/g, '#').slice(0, 80)}` : undefined)

/** Goes through what a session tells, from its beginning on, and has what they answered in it. [mayBeGuest]: what was typed between two times. */
function answersOf(times: Times, mayBeGuest: (from: number, to: number) => boolean): { rows: Row[]; take(line: Line, said?: Place): void; asked: ReadonlySet<string> } {
  const rows: Row[] = [], forms = new Map<string, Question & Pick<Row, 'said' | 'spoke'>>(), asked = new Set<string>(), typed = new Set<string>()
  let said: Row['said'] = '', began = '', project = ''
  /** When the agent spoke last, and the earliest that the last words to it may have been typed. */
  let spoke = NaN, from = Infinity
  const add = (row: Pick<Row, 'at' | 'said' | 'spoke' | 'words' | 'form'>): void => {
    if (!Number.isFinite(row.at)) return
    rows.push({ ...row, spoke: Number.isFinite(row.spoke) ? row.spoke : row.at, began, project })
    if (rows.length > ROWS_MAX) rows.shift()
    const like = alike(row)
    if (like) times.set(like, (times.get(like) ?? new Set()).add(row.at))
  }
  return {
    rows, asked,
    take(line, place) {
      const { at, cwd, agent, person, waited, asks = [], chosen } = line
      if (cwd) project = cwd.split(/[\\/]/).findLast(Boolean) ?? ''
      if (agent?.trim()) {
        said = place ?? clean(agent).slice(-SAID_LETTERS)
        spoke = at
      }
      for (const ask of asks) {
        asked.add(ask.id)
        forms.set(`${ask.id} ${ask.key}`, { ...ask, said, spoke: at })
      }
      for (const [key, answer] of Object.entries(chosen?.answers ?? {})) {
        const form = forms.get(`${chosen!.id} ${key}`), words = clean(string(answer))
        if (form && words && !mayBeGuest(at, at)) add({ at, said: form.said, spoke: form.spoke, words, form: { question: clean(form.question), options: form.options.map(({ label, description }) => ({ label: clean(label), description: clean(description) })) } })
      }
      const start = person?.trim().slice(0, 200)
      // Words that waited for the end of its turn were typed some time after those it worked on. What was given in the middle of a turn has the time it was typed.
      if (start && Number.isFinite(at)) from = !waited && at - spoke < WAITED_MS ? Math.min(from, at) : at
      // One that waited may be there as they typed it as well.
      const words = !start || (waited && typed.has(start)) || mayBeGuest(from, at) ? '' : theirs(person!)
      if (start) typed.add(start)
      // Words that nothing of an agent's stands before answer nothing.
      if (words && said) add({ at, said, spoke, words })
      if (words) began = words.slice(0, BEGAN_LETTERS)
    },
  }
}

// ── all of them ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** Some of them, the newest first. [more]: there are older ones. */
export interface PastPage { answers: PastAnswer[]; more: boolean }

export interface Collect {
  /** The newest [limit] of what they answered before [before], ISO: a few more where several came at one moment, fewer where they are long. Null while it still reads. */
  page(ask: { before?: string; limit: number }): Promise<PastPage | null>
  close(): void
}

export function openCollect({ machine, places, dataDir, isTalking, log, pause = (ms) => new Promise((done) => { setTimeout(done, ms) }), waitMs = WAIT_MS }: {
  /** This computer's id. */
  machine(): string
  /** Where sessions lie: each account's `projects` of Claude Code's, and its home of Codex's. */
  places(): { claude: readonly string[]; codex: readonly string[] }
  /** Harness's, with the search index in it. */
  dataDir: string
  /** The person talks with Chief. */
  isTalking(): boolean
  log: Log
  pause?(ms: number): Promise<void>
  waitMs?: number
}): Collect {
  /** What was read of each session, by its path or its id: all before [before]. */
  const kept = new Map<string, { before: number; rows: Row[] }>(), times: Times = new Map()
  const isOften = (row: Row): boolean => (times.get(alike(row) ?? '')?.size ?? 0) >= OFTEN
  let isClosed = false, working: Promise<unknown> = Promise.resolve(), idle: NodeJS.Timeout | undefined
  let mayBeGuest: Parameters<typeof answersOf>[1] = () => false, isTold = false
  const letGo = (): void => { kept.clear(); times.clear(); began = 0 }
  /** Whoever begins from now is told so until they go on, however often they ask. */
  let began = 0

  /** Of whichever agent a guest held control: which sessions are that one's, nobody has written down. */
  const guests = (): typeof mayBeGuest => {
    const now = Date.now(), holds = controlHolds(join(dataDir, CONTROL_HISTORY_FILE), now)
    if (!holds && !isTold) {
      isTold = true
      log('past: who held control here cannot be read, so nothing of the last 30 days is given')
    }
    const all = holds ?? [{ at: now - HISTORY_KEEP_MS, until: null }]
    return (from, to) => all.some(({ at, until }) => to >= at - HANDS_CHANGE_MS && from <= (until ?? Infinity) + HANDS_CHANGE_MS)
  }

  /** [handle]'s bytes, unpacked where they are packed, with a rest after each piece. */
  const paced = (handle: FileHandle, isPacked: boolean): LineSource => {
    let since = performance.now(), piece: Buffer = Buffer.alloc(0)
    const rest = async (): Promise<void> => {
      await pause(Math.min(RESTS * (performance.now() - since), REST_MAX_MS))
      while (isTalking() && !isClosed) await pause(REST_MAX_MS)
      since = performance.now()
    }
    if (!isPacked) return { read: async (...to) => { await rest(); return handle.read(...to) } }
    // Its end is told by the last of them, a fault of either too.
    const pieces = pipeline(handle.createReadStream({ autoClose: false }), createZstdDecompress(), () => {})[Symbol.asyncIterator]() as AsyncIterator<Buffer>
    return { read: async (buffer, offset, length) => {
      if (!piece.length) {
        await rest()
        const next = await pieces.next()
        if (next.done) return { bytesRead: 0 }
        piece = next.value
      }
      const bytesRead = piece.copy(buffer, offset, 0, length)
      piece = piece.subarray(bytesRead)
      return { bytesRead }
    } }
  }

  const fromFile = async (path: string, engine: Engine): Promise<Row[]> => {
    if (isClosed) return []
    const its = answersOf(times, mayBeGuest), isPacked = path.endsWith('.zst'), handle = await openTranscript(path)
    let isOthers = false
    try {
      await forEachLine(path, 0, ({ text, offset }) => {
        const line = isOthers ? null : engine.tells(text)
        if (line === 'others') isOthers = true
        else if (line) its.take(line, isPacked ? undefined : { offset, length: Buffer.byteLength(text) })
      }, { skip: (head) => engine.isIdle(head, its.asked), shouldStop: () => isOthers || isClosed, handle: paced(handle, isPacked) })
    } finally { await handle.close().catch(() => {}) }
    return isOthers ? [] : its.rows
  }

  const fromIndex = (store: SessionSearchStore, id: string): Row[] => {
    const its = answersOf(times, mayBeGuest), { cwd } = store.session(id)!, turns = []
    for (let tail = store.tail(id, { maxChars: Infinity }); tail; tail = tail.hasMore ? store.tail(id, { maxChars: Infinity, beforeTurn: tail.rows[0]!.turn }) : null) turns.unshift(...tail.rows)
    for (const { at, ask, answer } of turns) its.take({ at: at ?? NaN, cwd, person: ask, agent: '' }), its.take({ at: at ?? NaN, agent: answer })
    return its.rows
  }

  /** Each session once: it may lie in two accounts' folders, or packed beside where somebody went on with it. */
  const files = async (): Promise<Map<string, Session>> => {
    const found = new Map<string, Session>(), { claude: projects, codex: homes } = places(), seen = new Set<string>()
    const roots = [...projects.map((root) => ({ root, engine: claude })), ...homes.flatMap((home) => ['sessions', 'archived_sessions'].map((folder) => ({ root: join(home, folder), engine: codex })))]
    for (const { root, engine } of roots) {
      if (isClosed) break
      // An account's folder may be a link to another's.
      const real = await realpath(root).catch(() => root)
      if (isClosed) break
      if (seen.has(real)) continue
      seen.add(real)
      for (const name of await readdir(root, { recursive: true }).catch(() => [])) {
        if (isClosed) break
        // What an agent asked of its helpers is in files of their own.
        if (!/\.jsonl(?:\.zst)?$/.test(name) || /(?:^|[\\/])(?:subagents[\\/]|agent-[^\\/]*$)/.test(name)) continue
        const path = join(root, name), info = await stat(path).catch(() => null)
        const id = /([0-9a-f]{8}-[0-9a-f-]{27})\.jsonl/.exec(basename(name))?.[1] ?? createHash('sha256').update(path).digest('hex').slice(0, 12)
        if (info?.isFile() && info.mtimeMs > (found.get(id)?.ended ?? 0)) found.set(id, { id, engine, path, ended: info.mtimeMs })
      }
    }
    return found
  }

  /** The newest of all, each with its session, and whether there are older ones. */
  const newest = async (store: SessionSearchStore | null, before: number, limit: number): Promise<{ found: Found[]; more: boolean }> => {
    const sessions = await files(), read: Found[] = []
    for (const id of store?.sessionIds() ?? []) {
      const { engine, turns, lastAt } = store!.session(id)!
      if (!sessions.has(id) && turns && lastAt && (engine === 'claude' || engine === 'codex')) sessions.set(id, { id, engine: engine === 'claude' ? claude : codex, path: null, ended: lastAt })
    }
    /** Those of the days after [day], as many as go on a page: with what came at the same moment as the last, since the next page begins before it. */
    const after = (day: string, isAll: boolean): { found: Found[]; more: boolean } | null => {
      const sure = read.filter(({ row }) => dayOf(row.at) > day && !isOften(row)).sort((a, b) => b.row.at - a.row.at)
      if (!isAll && sure.length < limit) return null
      const found = sure.filter(({ row }, i) => i < limit || row.at === sure[limit - 1]!.row.at)
      return { found, more: !isAll || found.length < sure.length }
    }
    let day = ''
    for (const session of [...sessions.values()].sort((a, b) => b.ended - a.ended)) {
      // Whatever this one has, and those that ended before it, is of its day or older: how often something was said on the days after it is known.
      if (dayOf(session.ended) !== day) {
        day = dayOf(session.ended)
        const page = after(day, false)
        if (page) return page
      }
      if (isClosed) break
      const key = session.path ?? session.id
      let had = kept.get(key)
      if (!had || had.before < before) {
        const rows = session.path === null ? fromIndex(store!, session.id) : await fromFile(session.path, session.engine).catch((error: unknown): Row[] => {
          log(`past: a session cannot be read · ${errorKind(error)}`)
          return []
        })
        if (isClosed) break
        kept.set(key, had = { before, rows })
      }
      const { rows } = had
      rows.forEach((row, i) => { if (row.at < before) read.push({ row, before: rows.slice(Math.max(0, i - TOLD + 1), i), session }) })
    }
    return after('', true)!
  }

  /** With the end of their talk: what stood before each of their last words, and these. A timer's are none of theirs. [texts]: what the agents told, as far as this page has it: each stands in
   *  eight answers, and a page of 200 takes 30 ms with that, and 125 without. */
  const answer = async ({ row: { at, said, spoke, ...row }, before, session: { id, path, engine } }: Found, texts: Map<Place, string>): Promise<PastAnswer | null> => {
    const talk: NonNullable<PastAnswer['talk']> = [], had = new Set<Row['said']>(), time = (ms: number): string => new Date(ms).toISOString()
    const places = [...before.map((one) => one.said), said].some((one) => typeof one !== 'string'), handle = places ? await openTranscript(path!).catch(() => null) : null
    const textOf = async (one: Row['said']): Promise<string> => {
      if (typeof one === 'string') return one
      if (texts.has(one) || !handle) return texts.get(one) ?? ''
      const { buffer, bytesRead } = await handle.read(Buffer.alloc(one.length), 0, one.length, one.offset), line = engine.tells(buffer.toString('utf8', 0, bytesRead))
      const text = clean((line !== 'others' && line?.agent) || '').slice(-SAID_LETTERS)
      texts.set(one, text)
      return text
    }
    try {
      for (const one of before) {
        if (isOften(one)) continue
        const text = had.has(one.said) ? '' : await textOf(one.said).catch(() => '')
        had.add(one.said)
        if (text) talk.push({ from: 'agent', message: 0, at: time(one.spoke), text })
        talk.push({ from: 'person', message: 0, at: time(one.at), text: one.words.slice(0, BEGAN_LETTERS) })
      }
      const text = await textOf(said)
      if (!text && typeof said !== 'string') return null
      if (text && !had.has(said)) talk.push({ from: 'agent', message: 0, at: time(spoke), text })
      return { agent: id, machine: machine(), at: time(at), said: text, talk, ...row }
    } finally { await handle?.close().catch(() => {}) }
  }

  const read = async (before: number, limit: number): Promise<PastPage> => {
    if (isClosed) return { answers: [], more: false }
    mayBeGuest = guests()
    const opened = SessionSearchStore.openReader(join(dataDir, SESSION_SEARCH_FILE)), store = opened instanceof SessionSearchStore ? opened : null
    try {
      for (let to = before; ;) {
        // What was given is not asked for again, but for this very page.
        for (const its of kept.values()) if (its.before > to) Object.assign(its, { before: to, rows: its.rows.filter(({ at }) => at < to) })
        const { found, more } = await newest(store, to, limit), answers = new Map<string, PastAnswer>(), texts = new Map<Place, string>()
        let letters = 0, last = 0
        for (const one of found) {
          if (isClosed) break
          if (letters > PAGE_LETTERS && one.row.at !== last) return { answers: [...answers.values()], more: true }
          last = one.row.at
          const its = await answer(one, texts)
          if (!its) continue
          letters += its.said.length + its.began.length + its.words.length
          // A session that somebody went on with in a copy has it twice, at one moment.
          answers.set(`${its.at} ${its.form?.question ?? ''} ${its.words}`, its)
        }
        if (answers.size || !more || isClosed) return { answers: [...answers.values()], more: more && !isClosed }
        to = last
      }
    } finally { store?.close() }
  }

  return {
    page({ before, limit }) {
      if (isClosed) return Promise.resolve(null)
      clearTimeout(idle)
      idle = setTimeout(letGo, IDLE_MS)
      idle.unref()
      const its = working.then(() => read(before === undefined ? began ||= Date.now() : Date.parse(before), limit))
      working = its.catch(() => {})
      let late: NodeJS.Timeout | undefined
      return Promise.race([its, new Promise<null>((done) => { late = setTimeout(done, waitMs, null) })]).then((page) => isClosed ? null : page).finally(() => clearTimeout(late))
    },
    close() {
      isClosed = true
      clearTimeout(idle)
      letGo()
    },
  }
}
