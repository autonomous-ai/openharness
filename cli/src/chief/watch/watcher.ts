/**
 * Chief's files, read for whoever watches (devices/harness-pro/docs/chief.md, "Watching it"). It keeps a short line of
 * each step in memory and where its whole text is on disk, follows the files as they grow, and writes one thing only:
 * the person's marks. Chief's process knows nothing of it.
 */
import { appendFile, open, readFile, stat, type FileHandle } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { ChiefAgent, ChiefList, ChiefMessage, Decision, Log, Mark, Step } from '../types.js'
import { isOpen } from '../brain/check.js'
import { readAnswer } from '../brain/look.js'
import { isFileName } from '../listen/kept.js'
import { redact } from '../listen/redact.js'
import { aloud } from '../brain/speech.js'
import type { Answer, Answers, Ask, Brief, Cause, CauseKind, ChiefEvent, LiveWords, MarkedCase, MarkedStep, News, Now, Took, Watched, WatchedAgent, Why } from './protocol.js'
import { Events, gistOf, ownWords } from './events.js'
import { causesOf } from './cause.js'
import { tookOf } from './time.js'
import { madeOf, noteLines, saidIn } from './plain.js'
import { EVERY_MS, openListener, type Words } from './live.js'
import { paceFile, type Pace } from './pace.js'
import { readRunning, stepsFiles, stepsFolder } from './store.js'

/** Two of a look's three make it the person's (brain/think.ts). */
const AGREE = 2
const HOUR = 3_600_000
/** A look that never ended is over after this: Chief was killed in it. */
const LOOK_OVER_MS = 5 * 60_000
export const PAGE_STEPS = 500
const PAGE_EVENTS = 100
/** Thoughts heard of before their step was read. */
const HEARD_MOST = 200
const STORY_STEPS = 200
/** What asks the model. */
const ASKS = new Set<string>(['look', 'check', 'think', 'talk'])
/** Steps read side by side while words are looked for. */
const SEARCH_AT_ONCE = 64
const WHY_CHARS = 200
/** Sentences kept of a message: the one that made Chief act is chosen among them. */
const SAID_MOST = 16
const WORDS_CHARS = 1_000
/** What is read to find where something went wrong. */
const CAUSE_STEPS = 24
const CAUSE_MESSAGES = 600
const NOTE_CHARS = 2_000
const READ_BLOCK = 8 * 1024 * 1024
/**
 * How often the files' sizes are looked at while someone watches, and never else. The system's own word of a change came
 * 1.4 s late, or not at all, on a Mac with 120 agents (2026-12-29).
 */
export const BEAT_MS = 250
/** How often it is asked whether Chief still runs, and whether a look has been given up. */
const SLOW_MS = 5_000
/** Each so many beats, whether a new file of steps began. */
const LIST_BEATS = 8

interface Entry { brief: Brief; where: Array<{ file: string; from: number; length: number }> }

const markOf = ({ right, note, cause }: Mark): NonNullable<Brief['mark']> => ({ right, ...(note ? { note } : {}), ...(cause ? { cause } : {}) })
const parse = <T>(line: string): T | null => { try { return JSON.parse(line) as T } catch { return null } }
/** Whether the last line of a file has no end. */
async function isCut(path: string): Promise<boolean> {
  const handle = await open(path, 'r').catch(goneIsNone)
  if (!handle) return false
  try {
    const { size } = await handle.stat(), last = Buffer.alloc(1)
    if (size) await handle.read(last, 0, 1, size - 1)
    return size > 0 && last[0] !== 10
  } finally { await handle.close() }
}
const goneIsNone = (error: NodeJS.ErrnoException): null => { if (error.code === 'ENOENT') return null; throw error }
const jsonl = async <T>(path: string): Promise<T[]> =>
  (await readFile(path, 'utf8').catch(() => '')).split('\n').flatMap((line) => { const value = line && parse<T>(line); return value ? [value] : [] })

/** What the stream needs of a step, or of a line that adds to one. */
export function briefOf(step: Partial<Step> & { id: string }): Partial<Brief> & { id: string } {
  const { id, at, ms, kind, title, from, agent, decision, runs, code, spent, early, talk, began, ended } = step
  const brief: Partial<Brief> & { id: string } = { id, at, ms, kind, title, from, agent, decision, spent, early, talk, began, ended }
  if (kind === 'heard' || kind === 'said' || kind === 'sent' || kind === 'page' || step.in !== undefined && kind === undefined) brief.words = step.in?.slice(0, WORDS_CHARS)
  // The tone it is said in is for the voice alone.
  const tone = TONE.exec(brief.words ?? '')
  if (tone) brief.words = brief.words!.slice(tone[0].length)
  if (title?.startsWith('Answered: ') && runs?.length) brief.title = `Answered: ${untoned(aloud(runs.at(-1)!.out ?? '').said ?? title.slice('Answered: '.length)) || 'nothing'}`
  else if (title && /^(?:Said|Not said): /.test(title)) brief.title = title.replace(/: .*/su, (said) => `: ${untoned(said.slice(2))}`)
  if (runs) {
    brief.runs = runs.map((run) => {
      const answer = run.failed === undefined ? readAnswer(run.out ?? '') : undefined
      const tools = run.tools?.reduce((all, one) => all + one.ms, 0)
      return { ms: run.ms, waited: run.waited, first: run.first, tools: tools || undefined, tokens: run.tokens, failed: run.failed, bring: answer?.bring, why: answer?.why.slice(0, WHY_CHARS) || undefined }
    })
  }
  if (code?.length) { brief.code = code.at(-1)!.slice(0, 300); brief.first = code[0]!.slice(0, 300) }
  brief.gist = gistOf(step)
  if (kind === 'message' && step.in !== undefined) brief.lines = saidIn(ownWords(step.in) ?? '', SAID_MOST)
  else if (kind === 'page' && step.in !== undefined) brief.lines = noteLines(step.in)
  else if (runs?.length && title?.startsWith('Thought about')) brief.lines = madeOf(runs.at(-1)!.out ?? '')
  for (const key of Object.keys(brief) as Array<keyof Brief>) if (brief[key] === undefined) delete brief[key]
  return brief
}

/** The person said later, and it is not later yet. */
const isPutOff = (d: Decision): boolean => d.how === 'later' && d.until !== undefined && Date.parse(d.until) > Date.now()

const TONE = /^\s*\[([a-z][a-z -]{1,24})\]\s*/iu
const untoned = (text: string): string => text.trim().replace(TONE, '')

export const bringing = (brief: Brief): number => brief.runs?.filter((run) => run.bring).length ?? 0
const heardBack = (brief: Brief): boolean => brief.runs?.some((run) => run.bring !== undefined) ?? false

/** Why an agent's last message is where it is. [look]: the last look at it. [became]: the last decision step about it. */
export function whyOf(agent: ChiefAgent, look: Brief | undefined, waits: Decision | undefined, running: boolean, became?: Brief): Why {
  const step = look?.id
  if (waits && isPutOff(waits)) return { is: 'later', text: waits.question, until: waits.until, step }
  if (waits) return { is: 'waits', text: `Waits for you: ${waits.question}`, step }
  const current = look && Date.parse(look.at) >= Date.parse(agent.at) - 60_000 ? look : undefined
  if (current && !current.runs) {
    return running ? { is: 'looking', text: 'Chief is looking at it now.', step } : { is: 'fault', text: 'Chief ended while it looked at this.', step }
  }
  if (agent.state === 'working') return { is: 'working', text: 'It is at work. Chief looks when it asks or stops.', step }
  if (agent.state === 'stopped' || agent.state === 'gone') return { is: 'answered', text: 'It is closed, so it can take no answer.', step }
  if (!agent.last) return { is: 'unseen', text: 'It has written nothing yet.' }
  if (agent.last <= agent.answered) {
    return { is: 'answered', text: agent.person === agent.answered ? 'You wrote to it last.' : 'Another agent wrote to it last.', step }
  }
  if (!current) return { is: 'unseen', text: look ? 'Chief has not looked since it last changed.' : 'Chief has not looked at it: it stopped before Chief started, or more than a day ago.', step }
  const said = current.runs!.filter((run) => run.bring !== undefined).length
  if (!heardBack(current)) return { is: 'fault', text: `No look came through: ${current.runs![0]?.failed ?? 'no answer'}.`, step }
  const yes = bringing(current)
  if (yes >= AGREE) return { is: 'held', text: `${yes} of ${said} ${said === 1 ? 'look' : 'looks'} would bring it. ${became && became.at >= current.at ? became.title : current.code ?? 'It is not open now.'}`, step }
  const because = current.runs!.find((run) => run.bring === false)?.why
  return { is: 'left', text: `${yes ? `Only ${yes}` : 'None'} of ${said} ${said === 1 ? 'look' : 'looks'} would bring it.`, ...(because ? { because } : {}), step }
}

export interface Watcher extends Watched {
  /** Every step that is kept has been read. */
  ready: Promise<void>
  /** Those of [ids] that are kept, by time. */
  briefs(ids: string[]): Brief[]
  event(id: string): ChiefEvent | null
}

export function openWatcher(folder: string, log: Log = () => {}): Watcher {
  const dir = stepsFolder(folder)
  const entries = new Map<string, Entry>()
  /** By time, oldest first. */
  let order: Entry[] = []
  const read = new Map<string, number>()
  const marks = new Map<string, Mark>()
  const lastLook = new Map<string, Brief>()
  const lastDecision = new Map<string, Brief>()
  /** By decision, why Chief began no talk about it, as last said. */
  let list: ChiefList | null = null
  /** The last look at what each step told of. */
  const lookFrom = new Map<string, string>()
  let live = new Set<string>()
  const events: Events = new Events({ brief: (id) => entries.get(id)?.brief, decision: (id) => decisions.get(id), name: (id) => nameOf(id), isLive: (step) => live.has(step.id), now: Date.now })
  let decisions = new Map<string, Decision>()
  let agents: ChiefAgent[] = []
  let computers: Now['computers'] = []
  let page = ''
  let letters: string | undefined
  let loading = true
  let closed = false
  const followers = new Set<(news: News) => void>()
  const fresh = new Set<string>()

  // --- The files ---

  /** Its place by time: nearly always the end. */
  const place = (list: Entry[], at: string): number => {
    let low = 0, high = list.length
    while (low < high) { const mid = (low + high) >> 1; if (list[mid]!.brief.at <= at) low = mid + 1; else high = mid }
    return low
  }

  /** Takes in a line. [older]: its file is before those read already. False for one that adds to a step not known. */
  const take = (step: Partial<Step> & { id: string }, where: Entry['where'][number], older: boolean, into: Entry[]): void => {
    const brief = briefOf(step)
    const had = entries.get(step.id)
    if (!had) {
      const entry: Entry = { brief: { at: '', kind: 'fault', title: '', ...brief } as Brief, where: [where] }
      const mark = marks.get(step.id)
      if (mark) entry.brief.mark = markOf(mark)
      entries.set(step.id, entry)
      if (entry.brief.at) into.splice(place(into, entry.brief.at), 0, entry)
    } else {
      const placed = had.brief.at !== ''
      // When it began stays the first line's.
      const at = older ? step.at ?? had.brief.at : had.brief.at || step.at || ''
      had.brief = older ? { ...brief, ...had.brief, ...(placed ? {} : { kind: brief.kind, title: had.brief.title || brief.title }), at } as Brief : { ...had.brief, ...brief, at }
      if (older) had.where.unshift(where); else had.where.push(where)
      if (!placed && at) into.splice(place(into, at), 0, had)
    }
    const now = entries.get(step.id)!.brief
    // Begun again on the same words of the agent: a look before it came from the same step.
    if (!had && now.kind === 'look' && now.from) {
      const before = now.from.map((id) => lookFrom.get(id)).find((id) => id !== undefined)
      if (before && !older) now.again = before
      for (const id of now.from) if (!older || !lookFrom.has(id)) lookFrom.set(id, now.id)
    }
    if (now.kind === 'look' && now.agent && !(lastLook.get(now.agent)?.at! > now.at)) lastLook.set(now.agent, now)
    if (now.kind === 'decision' && now.agent && !(lastDecision.get(now.agent)?.at! > now.at)) lastDecision.set(now.agent, now)
    fresh.add(step.id)
    if (!loading) events.add(now)
  }

  /** What was written in [file] since it was last read. */
  async function grow(file: string, older = false): Promise<void> {
    let handle: FileHandle
    try { handle = await open(join(dir, file), 'r') } catch { return }
    const into: Entry[] = older ? [] : order
    try {
      const size = (await handle.stat()).size
      let from = read.get(file) ?? 0
      let block = READ_BLOCK
      while (from < size && !closed) {
        const bytes = Buffer.alloc(Math.min(block, size - from))
        const { bytesRead } = await handle.read(bytes, 0, bytes.length, from)
        const end = bytes.lastIndexOf(10, bytesRead - 1)
        if (end < 0) {
          // A line longer than the block, or one still being written.
          if (from + bytesRead >= size) break
          block *= 2
          continue
        }
        for (let at = 0; at <= end;) {
          const next = bytes.indexOf(10, at)
          const step = next > at ? parse<Partial<Step> & { id: string }>(bytes.toString('utf8', at, next)) : null
          if (step && typeof step.id === 'string') take(step, { file, from: from + at, length: next - at }, older, into)
          at = next + 1
        }
        from += end + 1
        read.set(file, from)
      }
      if (older) order = into.length && order.length && into.at(-1)!.brief.at > order[0]!.brief.at
        ? [...into, ...order].sort((a, b) => (a.brief.at < b.brief.at ? -1 : a.brief.at > b.brief.at ? 1 : 0)) : [...into, ...order]
    } finally { await handle.close() }
  }

  /** One whole, or what is left of it when its file was just taken out. */
  async function whole(entry: Entry): Promise<Step> {
    let step = {} as Step
    for (const { file, from, length } of entry.where) {
      const handle = await open(join(dir, file), 'r').catch(goneIsNone)
      if (!handle) continue
      try {
        const bytes = Buffer.alloc(length)
        await handle.read(bytes, 0, length, from)
        const line = parse<Step>(bytes.toString('utf8'))
        if (line) step = { ...step, ...line, at: step.at ?? line.at }
      } finally { await handle.close() }
    }
    return step
  }

  let pace: Pace | null = null, back: Now['back'] | null = null
  const readers: Record<string, () => Promise<void>> = {
    'state.json': async () => {
      const state = parse<{ machines?: Array<{ name: string; reachable: boolean }>; agents?: ChiefAgent[] }>(await readFile(join(folder, 'state.json'), 'utf8').catch(() => ''))
      agents = state?.agents ?? []
      computers = (state?.machines ?? []).map(({ name, reachable }) => ({ name, reachable }))
    },
    'decisions.jsonl': async () => {
      // The person's word to Chief stands over any line after it (chief.md, "What is copied, and who wins").
      const next = new Map<string, Decision & { w?: string }>()
      for (const line of await jsonl<Decision & { w?: string }>(join(folder, 'decisions.jsonl'))) {
        const had = next.get(line.id), isSaid = line.how === 'said', wasSaid = had?.how === 'said'
        // Of two alike the one written last, in whatever order the lines of two computers came.
        if (!had || (isSaid === wasSaid ? (line.w ?? '') >= (had.w ?? '') : isSaid)) next.set(line.id, line)
      }
      decisions = next
    },
    'list.json': async () => {
      const read = parse<ChiefList>(await readFile(join(folder, 'list.json'), 'utf8').catch(() => ''))
      list = Array.isArray(read?.rows) ? read : null
    },
    'page.md': async () => { page = await readFile(join(folder, 'page.md'), 'utf8').catch(() => '') },
    'marks.jsonl': async () => {
      for (const mark of await jsonl<Mark>(join(folder, 'marks.jsonl'))) {
        const had = marks.get(mark.step)
        marks.set(mark.step, mark)
        const entry = entries.get(mark.step)
        if (entry && (had?.t !== mark.t)) { entry.brief.mark = markOf(mark); fresh.add(mark.step) }
      }
    },
    'running.json': async () => {},
    'pace.json': async () => { pace = parse<{ pace: Pace | null }>(await readFile(paceFile(folder), 'utf8').catch(() => ''))?.pace ?? null },
    'past.json': async () => {
      const { looked, of, isOver } = parse<{ looked?: number; of?: number; isOver?: true }>(await readFile(join(folder, 'past.json'), 'utf8').catch(() => '')) ?? {}
      back = !isOver && Number.isSafeInteger(looked) && Number.isSafeInteger(of) && looked! >= 0 && looked! < of! ? { looked: looked!, of: of! } : null
    },
    // Its letters are new each time Chief forgets (shared/book.ts): also when it wrote again before anyone looked.
    'book.json': async () => {
      const me = parse<{ me?: string }>(await readFile(join(folder, 'book.json'), 'utf8').catch(() => ''))?.me
      if (me === undefined) return
      if (letters !== undefined && me !== letters) forgotten()
      letters = me
    },
  }

  // --- Following them ---

  const seen = new Map<string, string>()
  let stepFiles: string[] = []
  let beats = 0
  let sweeping: Promise<void> | undefined
  let beat: NodeJS.Timeout | undefined

  /** Reads what changed since the last time: a stat for each file that has not. */
  async function sweep(list: boolean): Promise<void> {
    // Its folder stays, with nothing of what was in it (`harness chief forget`).
    if (order.length && !existsSync(dir)) { forgotten(); return }
    if (letters !== undefined) await readers['book.json']!()
    // The first ever, or all of them back after the folder was away or emptied.
    if (!order.length && (await stepsFiles(dir)).length) {
      for (const one of Object.values(readers)) await one()
      await readAll()
      if (order.length) { const news: News = { now: now(), again: true }; for (const one of followers) one(news) }
    }
    let changed = false
    if (list || !stepFiles.length) {
      const files = await stepsFiles(dir)
      stepFiles = files.slice(-2)
      changed = expire(new Set(files))
    }
    const look = async (path: string, name: string, take: () => Promise<void>): Promise<void> => {
      const at = await stat(path).then((is) => `${is.size} ${is.mtimeMs}`, () => 'none')
      if (seen.get(name) === at) return
      seen.set(name, at)
      await take()
      changed = true
    }
    for (const file of stepFiles) await look(join(dir, file), file, () => grow(file))
    for (const [name, take] of Object.entries(readers)) await look(join(folder, name), name, take)
    if (changed) tell()
  }
  const refresh = (list = true): Promise<void> => sweeping ??= sweep(list)
    .catch((error: NodeJS.ErrnoException) => log(`a file of Chief's could not be read: ${error.code ?? error.name}`))
    .finally(() => { sweeping = undefined })
  const run = (): void => {
    if (closed || !followers.size || beat) return
    beat = setTimeout(() => { beat = undefined; void refresh((beats += 1) % LIST_BEATS === 0).then(run) }, BEAT_MS)
  }

  /** A look under way or a Chief that was killed changes no file: how all stands is told again when it reads differently. */
  let told = ''
  const reading = new Set<string>()
  const tell = (): void => {
    if (loading) { for (const one of followers) one({ now: now() }); return }
    // Of what is new, and of what was under way and is no more.
    const was = live
    live = liveNow()
    const changed = new Set([...fresh, ...[...was].filter((id) => !live.has(id)), ...[...live].filter((id) => !was.has(id))].flatMap((id) => events.changedBy(id)))
    const shown = [...changed].flatMap((id) => events.get(id) ?? [])
    const steps = [...fresh].flatMap((id) => { const e = entries.get(id); return e?.brief.at ? [e.brief] : [] }).slice(-PAGE_STEPS)
    fresh.clear()
    const stands = now()
    const news: News = { now: stands, ...(steps.length ? { steps } : {}), ...(shown.length ? { events: shown.sort((a, b) => a.at.localeCompare(b.at)).slice(-PAGE_EVENTS) } : {}) }
    told = JSON.stringify(stands)
    for (const event of shown) if (event.now === 'reading') reading.add(event.id); else reading.delete(event.id)
    for (const one of followers) one(news)
  }
  let slow: NodeJS.Timeout | undefined
  const rest = (): void => {
    clearTimeout(beat); clearInterval(slow); clearTimeout(telling)
    beat = slow = telling = undefined
    void ear?.then((one) => one?.close())
    ear = undefined
    early.clear()
  }
  // The words of a thought as it comes: Chief's process is asked for them only while the page is open.
  let ear: ReturnType<typeof openListener> | undefined
  const said = new Map<string, LiveWords>(), early = new Map<string, Words>()
  let telling: NodeJS.Timeout | undefined
  const hear = (words: Words): void => {
    early.set(`${words.step} ${words.run}`, words)
    if (early.size > HEARD_MOST) early.delete(early.keys().next().value!)
    telling ??= setTimeout(() => {
      telling = undefined
      // One whose step is not read yet waits for it: its file is looked at as often as this is told.
      for (const [key, { step, run, text }] of early) {
        const event = events.of(step)
        if (event) { early.delete(key); if (live.has(step)) said.set(key, { event, step, run, text }) }
      }
      if (said.size) { const news: News = { words: [...said.values()] }; for (const one of followers) one(news) }
      said.clear()
    }, EVERY_MS)
  }
  const listen = (): void => {
    if (ear || closed || !followers.size || !existsSync(folder)) return
    const mine = ear = openListener(folder, hear)
    void mine.then((one) => { if (ear !== mine) one?.close(); else if (!one) ear = undefined })
  }
  const tellIfOther = (): void => {
    // One that was being read and never looked at changes no file either.
    const over = [...reading].filter((id) => events.get(id)?.now !== 'reading')
    for (const id of over) { reading.delete(id); fresh.add(id) }
    if (over.length || JSON.stringify(now()) !== told) tell()
  }

  /** Files past their seven days were taken out: what they held is let go. */
  const expire = (files: ReadonlySet<string>): boolean => {
    if ([...read.keys()].every((file) => files.has(file))) return false
    for (const file of read.keys()) if (!files.has(file)) read.delete(file)
    order = order.filter((entry) => {
      if (entry.where.every(({ file }) => files.has(file))) return true
      entries.delete(entry.brief.id)
      return false
    })
    return true
  }

  /** `harness chief forget`: all this holds goes too. */
  const forgotten = (): void => {
    for (const map of [entries, read, marks, lastLook, lastDecision, lookFrom, decisions, seen]) map.clear()
    fresh.clear()
    events.clear()
    order = []; agents = []; computers = []; page = ''; list = null; stepFiles = []
    for (const one of followers) one({ now: now(), again: true })
  }

  /** Every file of steps, the newest first, so that today is there at once. */
  async function readAll(): Promise<void> {
    loading = true
    for (const [i, file] of (await stepsFiles(dir)).reverse().entries()) {
      if (closed) return
      await grow(file, i > 0)
      if (i === 0) { live = liveNow(); events.rebuild(order.map((entry) => entry.brief)); tell() }
    }
    loading = false
    fresh.clear()
    live = liveNow()
    events.rebuild(order.map((entry) => entry.brief))
  }

  const ready = (async () => {
    for (const one of Object.values(readers)) await one()
    await readAll()
    tell()
  })()
  ready.catch((error: NodeJS.ErrnoException) => log(`Chief's steps could not be read: ${error.code ?? error.name}`))

  // --- What it answers ---

  /** An agent may have two open: the one that waits now goes before one put off. */
  const waitsFor = (id: string): Decision | undefined => {
    const its = [...decisions.values()].filter((d) => isOpen(d) && (d.agent === id || d.also?.some((one) => one.agent === id)))
    return its.find((d) => !isPutOff(d)) ?? its[0]
  }
  const nameOf = (id: string): string => agents.find((agent) => agent.id === id)?.name ?? 'an agent that is gone'

  const watchedAgent = (agent: ChiefAgent, running: boolean): WatchedAgent => ({
    id: agent.id, name: agent.name, engine: agent.engine, machine: agent.machineName, state: agent.state, at: agent.at,
    why: whyOf(agent, lastLook.get(agent.id), waitsFor(agent.id), running, lastDecision.get(agent.id)),
  })

  const liveNow = (): Set<string> => { const running = readRunning(folder); return new Set(running ? underWay(running.since, Date.now()).map((brief) => brief.id) : []) }
  /** Steps that have begun and not landed, since Chief started. */
  function underWay(since: string, at: number): Brief[] {
    const from = Math.max(Date.parse(since), at - LOOK_OVER_MS), found: Brief[] = []
    for (let i = order.length - 1; i >= 0 && Date.parse(order[i]!.brief.at) >= from; i -= 1) {
      const { brief } = order[i]!
      if (brief.ms !== undefined || brief.runs) continue
      if (brief.kind === 'sent' ? true : brief.kind === 'said' ? !brief.title.startsWith('Not said') : brief.kind === 'heard' ? brief.words === undefined : ASKS.has(brief.kind) && !brief.code) found.unshift(brief)
    }
    return found
  }
  /** What the person said that [step] answers, and each time the model was asked on the way. */
  function answerOf(step: Brief): { heard?: Brief; talks: Brief[] } {
    const talks: Brief[] = []
    let at: Brief | undefined = step
    for (let hops = 0; at && at.kind !== 'heard' && hops < 10; hops += 1) {
      const from: Brief[] = (at.from ?? []).flatMap((id) => entries.get(id)?.brief ?? [])
      at = from.find((one) => one.kind === 'talk') ?? from.find((one) => one.kind === 'heard')
      if (at?.kind === 'talk') talks.unshift(at)
    }
    return { ...(at?.words !== undefined ? { heard: at } : {}), talks }
  }
  const tookFor = (said: Brief): { took?: Took } => {
    const { heard, talks } = answerOf(said)
    const took = heard && tookOf(heard, talks, said)
    return took ? { took } : {}
  }
  /** Of any step of an exchange: the time until what was said on it. */
  const tookIn = (brief: Brief): { took?: Took } => {
    if (brief.kind === 'said') return tookFor(brief)
    if (brief.kind !== 'heard' && brief.kind !== 'talk') return {}
    const ids = new Set([brief.id])
    for (const { brief: next } of order.slice(Math.max(0, place(order, brief.at) - 1)).slice(0, STORY_STEPS)) {
      if (!next.from?.some((id) => ids.has(id))) continue
      if (next.kind === 'said') return tookFor(next)
      if (next.kind === 'talk') ids.add(next.id)
    }
    return {}
  }
  /** As the Pro has them, then those it was not sent. */
  function waiting(): Now['waiting'] {
    const rows = new Map(list?.rows.map((row, i) => [row.id, { topic: row.topic, i }] as const))
    const at = (id: string): number => rows.get(id)?.i ?? Infinity
    return [...decisions.values()].filter(isOpen).sort((a, b) => (at(a.id) === at(b.id) ? a.t.localeCompare(b.t) : at(a.id) - at(b.id)))
      .map(({ id, question, t, until }) => ({ id, question, t, ...(until ? { until } : {}), ...(rows.has(id) ? { topic: rows.get(id)!.topic } : {}) }))
  }

  function now(): Now {
    const running = readRunning(folder)
    return {
      chief: running?.doing ?? 'off', computers, agents: agents.filter((agent) => agent.state !== 'gone').map((agent) => watchedAgent(agent, !!running)),
      doing: running ? underWay(running.since, Date.now()) : [], waiting: waiting(), ...(running && pace ? { model: pace } : {}), ...(running && back ? { back } : {}), ...(loading ? { loading } : {}),
    }
  }

  /** Whether a step holds every one of [words], anywhere in it. [handles]: the files opened for this search. */
  async function hasWords(entry: Entry, words: string[], handles: Map<string, Promise<FileHandle | null>>): Promise<boolean> {
    let text = `${entry.brief.agent ? nameOf(entry.brief.agent) : ''} ${entry.brief.decision ?? ''} `
    for (const { file, from, length } of entry.where) {
      const handle = await (handles.get(file) ?? handles.set(file, open(join(dir, file), 'r').catch(goneIsNone)).get(file)!)
      if (!handle) return false
      const bytes = Buffer.allocUnsafe(length)
      await handle.read(bytes, 0, length, from)
      text += bytes.toString('utf8')
    }
    text = text.toLowerCase()
    return words.every((word) => text.includes(word))
  }

  async function eventsOf({ before, limit = PAGE_EVENTS, only, agent, words: said }: Extract<Ask, { get: 'events' }>): Promise<Answers['events']> {
    const words = (said ?? '').toLowerCase().split(/\s+/).filter(Boolean).slice(0, 10).map((word) => JSON.stringify(word).slice(1, -1))
    const most = Math.min(Math.max(1, limit), PAGE_EVENTS), found: ChiefEvent[] = []
    const handles = new Map<string, Promise<FileHandle | null>>()
    try {
      for (const id of events.newest(before)) {
        const event = events.get(id)
        if (!event || (only === 'you' && event.quiet)) continue
        const its = events.steps(id).flatMap((step) => entries.get(step) ?? [])
        if (agent && !its.some((entry) => entry.brief.agent === agent)) continue
        // Each word somewhere in it, whichever step has it.
        if (words.length) {
          const missing = new Set(words)
          for (const entry of its) for (const word of [...missing]) if (await hasWords(entry, [word], handles)) missing.delete(word)
          if (missing.size) continue
        }
        if (found.length === most) return { events: found, more: true }
        found.push(event)
      }
      return { events: found, more: loading }
    } finally { for (const handle of handles.values()) void handle.then((one) => one?.close(), () => {}) }
  }
  async function wholeEvent(id: string): Promise<Answer> {
    const event = events.get(events.of(id) ?? id)
    if (!event) return { error: 'That is no longer kept.' }
    const steps = await Promise.all(events.steps(event.id).slice(0, STORY_STEPS).map(stepAnswer))
    const about = steps.find((step) => step?.decision)?.decision, decision = about ? decisions.get(about) : undefined
    return { event, steps: steps.filter((step) => step !== undefined), ...(decision ? { decision } : {}) }
  }

  const stepAnswer = async (id: string): Promise<Answers['step'] | undefined> => {
    const entry = entries.get(id)
    const step = entry && await whole(entry)
    if (entry && step?.id) {
      const { brief } = entry, before = brief.again && entries.get(brief.again)?.brief
      return {
        ...step, title: brief.title, ...(brief.mark ? { mark: brief.mark } : {}), ...tookIn(brief),
        ...(before ? { again: { step: before.id, why: before.code ?? 'It gave no answer.' } } : {}),
        ...(brief.mark && !brief.mark.right ? { causes: await causes(brief, brief.mark.note ?? '') } : {}),
      }
    }
    // Gone after seven days, but for what was marked.
    const mark = marks.get(id)
    return mark?.of ? { ...mark.of, mark: markOf(mark) } : undefined
  }

  /** Where it went wrong, from the steps on the way to it. */
  async function causes(brief: Brief, note: string): Promise<Cause[]> {
    const { heard, talks } = answerOf(brief)
    // What is in its event, and for what Chief brought by itself the event it came from, with its looks.
    const own = [brief.id, ...(heard ? [] : brief.from ?? [])].flatMap((id) => events.of(id) ?? []).flatMap((id) => events.steps(id))
    const chain = new Set<string>([brief.id, ...(heard ? [heard.id] : []), ...talks.map((one) => one.id)])
    for (const id of own) {
      const one = entries.get(id)?.brief
      if (one && (one.at <= brief.at) && (['fault', 'sent'].includes(one.kind) || (!heard && ['look', 'check'].includes(one.kind)))) chain.add(id)
    }
    const steps = await Promise.all([...chain].flatMap((id) => entries.get(id) ?? []).slice(0, CAUSE_STEPS).map(whole))
    const asks = steps.filter((one) => ASKS.has(one.kind)).sort((a, b) => a.at.localeCompare(b.at))
    const day = new Date(Date.parse(brief.at) - 24 * HOUR).toISOString()
    const wrote: Array<{ step: string; who: string; at: string; text: string }> = []
    for (let i = place(order, brief.at) - 1; i >= 0 && order[i]!.brief.at >= day && wrote.length < CAUSE_MESSAGES; i -= 1) {
      const one = order[i]!
      if (one.brief.kind === 'message' && one.brief.agent) wrote.push({ step: one.brief.id, who: nameOf(one.brief.agent), at: one.brief.at, text: (await whole(one)).in ?? '' })
    }
    return causesOf({ note, asked: asks, others: steps.filter((one) => !ASKS.has(one.kind) && one.id !== heard?.id), wrote, ...tookIn(brief), ...(heard ? { heard: steps.find((one) => one.id === heard.id) } : {}) })
  }

  async function putMark({ step, right, note, cause: said }: { step: string; right: boolean; note?: string; cause?: CauseKind }): Promise<Answer> {
    const entry = entries.get(step)
    const had = marks.get(step)
    const of = entry ? await whole(entry) : had?.of
    if (!of) return { error: 'That step is no longer kept.' }
    const came = entry && of.kind === 'decision'
      ? await Promise.all((of.from ?? []).flatMap((id) => { const e = entries.get(id); return e?.brief.kind === 'look' ? [e] : [] }).slice(0, 2).map(whole)) : had?.came
    const decision = of.decision ? decisions.get(of.decision) : undefined
    const all = right || !entry ? [] : await causes(entry.brief, note ?? '')
    // What the person says stands also when they write more.
    const theirs = right ? undefined : said ?? (had?.cause?.by === 'person' && !had.right ? had.cause.what : undefined)
    const cause: Mark['cause'] = right ? undefined : theirs ? { text: 'They say so.', ...all.find((one) => one.what === theirs), what: theirs, by: 'person' } : all[0] ? { ...all[0], by: 'code' } : had?.cause
    const line: Mark = {
      t: new Date().toISOString(), step, right, ...(note?.trim() ? { note: redact(note.trim().slice(0, NOTE_CHARS)) } : {}),
      ...(cause ? { cause } : {}), of, ...(came?.length ? { came } : {}), ...(decision ? { decision } : {}),
    }
    // not a state file: a line is added, after one a crash cut on a line of its own
    const path = join(folder, 'marks.jsonl')
    await appendFile(path, `${await isCut(path) ? '\n' : ''}${JSON.stringify(line)}\n`, { mode: 0o600 })
    await readers['marks.jsonl']!()
    tell()
    return { ok: true }
  }

  const caseOf = (mark: Mark): MarkedCase[] => {
    const { of, decision } = mark
    if (!of) return []
    // A decision is marked for what the looks were told.
    const asked = of.kind === 'decision' ? mark.came?.[0] ?? of : of
    const brought = of.kind === 'decision' ? true : of.kind === 'look' ? bringing(briefOf(of) as Brief) >= AGREE : undefined
    return [{
      step: mark.step, kind: of.kind, at: of.at, t: mark.t, right: mark.right, ...(mark.note ? { note: mark.note } : {}), ...(mark.cause ? { cause: mark.cause } : {}),
      ...(asked.prompt ? { prompt: asked.prompt } : {}), ...(asked.in ? { in: asked.in } : {}), outs: (asked.runs ?? []).filter((run) => run.failed === undefined).map((run) => run.out),
      ...(brought === undefined ? {} : { brought, bring: mark.right ? brought : !brought }),
      ...(decision ? { decision: { id: decision.id, kind: decision.kind, question: decision.question, options: decision.options, facts: decision.facts, spoken: decision.spoken, pick: decision.pick,
        ...(decision.call !== undefined ? { call: decision.call } : {}), ...(decision.words ? { words: decision.words } : {}) } } : {}),
    }]
  }

  async function ask(it: Ask): Promise<Answer> {
    // With nobody following, this is when the files are read.
    if (!loading && !followers.size) await refresh()
    if ('mark' in it) return putMark(it.mark)
    switch (it.get) {
      case 'events': return eventsOf(it)
      case 'event': return wholeEvent(it.id)
      case 'step': return await stepAnswer(it.id) ?? { error: 'That step is no longer kept.' }
      case 'why': {
        const agent = agents.find((one) => one.id === it.agent)
        if (!agent) return { error: 'That agent is gone.' }
        return { agent: watchedAgent(agent, !!readRunning(folder)) }
      }
      case 'marks': return [...marks.values()].sort((a, b) => b.t.localeCompare(a.t)).map(({ t, step, right, note, cause, of }): MarkedStep => {
        const brief = entries.get(step)?.brief ?? (of && briefOf(of) as Brief)
        return { t, step, right, ...(note ? { note } : {}), ...(cause ? { cause } : {}), ...(brief ? { brief } : {}) }
      })
      case 'cases': return [...marks.values()].flatMap(caseOf)
    }
  }

  return {
    ready, ask,
    event: (id) => events.get(id),
    briefs: (ids) => ids.flatMap((id) => { const e = entries.get(id); return e?.brief.at ? [e.brief] : [] }).sort((a, b) => a.at.localeCompare(b.at)),
    follow(one) {
      followers.add(one)
      one({ now: now() })
      void ready.catch(() => {}).then(run)
      slow ??= setInterval(() => { listen(); tellIfOther() }, SLOW_MS)
      listen()
      return () => {
        followers.delete(one)
        if (!followers.size) rest()
      }
    },
    close() { closed = true; followers.clear(); rest() },
  }
}
