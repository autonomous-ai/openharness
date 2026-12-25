/**
 * A message's pictures going into an agent's box (#6162), against a stand-in box that does what the real ones were recorded
 * doing (engines/claude and engines/codex `__fixtures__`, `pictures-*`). The clock is faked, and `performance.now()` moves
 * with it. After every test the turn at the clipboard is free, every copy was let go, and no key reached what a person has
 * to answer.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MessageHold } from '../engines/facets/screen.js'
import { clipboardTurn } from '../lib/clipboardTurn.js'
import type { OsClipboardImageResult } from '../lib/osClipboard.js'
import { TERMINAL_ACTION_SUCCEEDED, TERMINAL_LEASE_REFUSED, terminalActionNotStarted, type TerminalActionResult } from '../lib/terminalTypes.js'
import { putPictures, takeOut, type PictureHands, type PictureLook, type PutPictures } from './messagePictures.js'

const now = (): number => performance.now()
const ms = (time: number): Promise<void> => new Promise((done) => { setTimeout(done, time) })
let began = 0
/** [happens] so many ms into the test. */
const at = (time: number, happens: () => void): void => { setTimeout(happens, began + time - now()) }

/** A wait for the turn at the clipboard that is longer than any test. */
const inTime = () => ({ until: now() + 100_000 })

/** Moves the clock on until [going] has ended. */
async function ended<T>(going: Promise<T>): Promise<T> {
  let over = false
  void going.then(() => { over = true }, () => { over = true })
  for (let steps = 0; steps < 50_000; steps++) {
    await new Promise((done) => { setImmediate(done) }) // the real one: everything that waits for no time has gone on
    if (over) return going
    vi.advanceTimersToNextTimer()
  }
  throw new Error('it never ended')
}

/** What lies on the computer's one clipboard, and whose copy it is, as lib/osClipboard.ts tells of it. */
class Clipboard {
  holds = 'words the person had copied'
  /** Our copies nobody has said `done` of. */
  kept = 0
  readonly journal: string[] = []
  private copy = {}
  put(what: string): object {
    this.holds = what
    this.journal.push(`copy ${what}`)
    return (this.copy = {})
  }
  ours(what: string): OsClipboardImageResult {
    const copy = this.put(what)
    this.kept++
    return { state: 'written', stillOurs: async () => { await ms(20); return this.copy === copy }, done: () => { this.kept-- } }
  }
}

/** What one Backspace takes: a mark and the picture it stands for, or a letter; the person's own typed at a time. */
interface Cell { text: string; mark?: number; of?: string; typed?: number }

/** An agent's box and what stands over it, and a person at its terminal. */
class Agent {
  cells: Cell[] = []
  /** What it waits on the person for. */
  asks: MessageHold | null = null
  goes = true
  /** How long a Ctrl+V takes to its mark, how far the screen is behind, how long a look, a key and a copy take. */
  takes = 45
  behind = 0
  lookMs = 0
  keyMs = 0
  copyMs = 0
  /** Until then it is starting and drops every Ctrl+V. */
  starts = 0
  /** Its screen is caught between two frames: an empty box that is none. */
  hidden = false
  readonly log: string[] = []
  readonly pressed: number[] = []
  /** Keys that went to what the person has to answer, later than a look could have told. */
  readonly answered: string[] = []
  private marks = 0
  private askedAt = 0
  private screens: { at: number; look: PictureLook }[] = []

  constructor(readonly engine: 'claude' | 'codex') {
    this.draw()
    agents.push(this)
  }

  /** What it did, its looks left out. */
  get did(): string[] { return this.log.filter((step) => step !== 'look') }
  get pictures(): string[] { return this.cells.flatMap(({ of }) => of ?? []) }

  /** Claude Code draws its dialog over a box that holds something, which keeps the keys, and in the place of an empty one;
   *  Codex always in its place. */
  private get dialogHasKeys(): boolean { return !!this.asks && (this.engine === 'codex' || !this.cells.length) }

  draw(): void {
    const look: PictureLook = this.dialogHasKeys ? { hold: this.asks, box: null } : {
      hold: this.asks && 'draft_open',
      box: {
        marks: this.cells.flatMap(({ mark }) => mark ?? []),
        rest: this.cells.filter(({ mark }) => !mark).map(({ text }) => text).join('').replaceAll(' ', ''), // for its hash
        cursor: this.engine === 'claude' ? this.cells.map(({ text }) => text).join('').length : null,
      },
    }
    this.screens.push({ at: Math.max(now() + this.behind, this.screens.at(-1)?.at ?? 0), look })
  }

  ask(what: MessageHold | null): void {
    this.asks = what
    this.askedAt = now()
    this.draw()
  }

  private add(cell: Cell): void {
    if (this.engine === 'claude' && this.cells.at(-1)?.mark) this.cells.push({ text: ' ' })
    this.cells.push(cell)
  }

  /** The person's own hand in its terminal. */
  type(words: string): void {
    for (const text of words) this.add({ text, typed: now() })
    this.draw()
  }

  /** What its Ctrl+V finds on the clipboard. */
  paste(what: string): void {
    if (what.endsWith('.png')) {
      const mark = ++this.marks
      this.add({ text: `[Image #${mark}]`, mark, of: what })
      this.log.push(`mark ${mark}`)
      clipboard.journal.push(`mark ${what}`)
    } else if (this.engine === 'codex') this.cells.push(...[...what].map((text) => ({ text })))
    this.draw()
  }

  private key(key: 'C-v' | 'BSpace'): void {
    this.log.push(key)
    this.pressed.push(now() - began)
    if (this.dialogHasKeys) {
      if (now() - this.askedAt > this.behind + this.lookMs + this.keyMs) this.answered.push(key)
    } else if (key === 'C-v') {
      if (now() - began >= this.starts) setTimeout(() => this.paste(clipboard.holds), this.takes)
    } else {
      const gone = this.cells.pop()
      if (gone?.typed !== undefined && now() - gone.typed > this.behind + this.lookMs + this.keyMs) this.answered.push(`${key} on ${gone.text}`)
      // The dialog that takes the box's place now is there by our own key: the next one has no excuse.
      if (!this.cells.length) this.askedAt = -Infinity
      this.draw()
    }
  }

  readonly hands: PictureHands = {
    look: async () => {
      this.log.push('look')
      const { look } = this.hidden ? { look: { hold: 'prompt_hidden' as const, box: { marks: [], rest: '', cursor: 0 } } }
        : this.screens.findLast((screen) => screen.at <= now()) ?? this.screens[0]!
      await ms(this.lookMs)
      return look
    },
    press: async (key, allowed) => {
      await ms(this.keyMs)
      if (!allowed()) return terminalActionNotStarted('terminal control revoked')
      this.key(key)
      return TERMINAL_ACTION_SUCCEEDED
    },
    copy: async (path) => {
      await ms(this.copyMs)
      this.log.push(`copy ${path}`)
      return clipboard.ours(path)
    },
    goes: () => this.goes,
    pressing: () => { this.log.push('going in') },
  }
}

let clipboard: Clipboard
let agents: Agent[]
const POLICY = { claude: { apartMs: 0, dropsKeys: false }, codex: { apartMs: 300, dropsKeys: true } }
const put = (agent: Agent, files: string[], hands: Partial<PictureHands> = {}) =>
  putPictures(files, POLICY[agent.engine], { ...agent.hands, ...hands })
const count = (agent: Agent, key: string): number => agent.log.filter((step) => step === key).length
const free = (): boolean => {
  let mine = false
  void clipboardTurn(async () => { mine = true }, inTime())
  return mine
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  began = now()
  clipboard = new Clipboard()
  agents = []
})
afterEach(async () => {
  const left = { turn: free() ? 'free' : 'held', copies: clipboard.kept, answered: agents.flatMap(({ answered }) => answered) }
  await ended(ms(20_000)) // longer than any turn: the next test stands in the same line
  vi.useRealTimers()
  expect(left).toEqual({ turn: 'free', copies: 0, answered: [] })
})

describe('pictures going in', () => {
  it('two into an empty box: copy, press, mark, copy, press, mark; marks [1, 2]', async () => {
    const agent = new Agent('claude')
    expect(await ended(put(agent, ['a.png', 'b.png']))).toEqual({ end: 'taken', marks: [1, 2], clean: true })
    expect(agent.did).toEqual(['copy a.png', 'going in', 'C-v', 'mark 1', 'copy b.png', 'C-v', 'mark 2'])
    expect(agent.log[agent.log.lastIndexOf('C-v') - 1]).toBe('look')
  })

  it('Codex: 300 ms between two presses, waited outside the turn', async () => {
    const agent = new Agent('codex')
    let other = Infinity
    at(150, () => { void clipboardTurn(async () => { other = now() - began }, inTime()) })
    expect(await ended(put(agent, ['a.png', 'b.png']))).toEqual({ end: 'taken', marks: [1, 2], clean: true })
    expect(agent.pressed[1]! - agent.pressed[0]!).toBeGreaterThanOrEqual(300)
    expect(other).toBe(150)
  })

  it('an agent that starts: pressed again each second, in at the third; every try its own turn', async () => {
    const agent = new Agent('codex')
    agent.starts = 1_500
    let other = 0
    at(500, () => { void clipboardTurn(async () => { other = agent.pressed.length }, inTime()) })
    expect(await ended(put(agent, ['a.png']))).toEqual({ end: 'taken', marks: [1], clean: true })
    expect(agent.did).toEqual(['copy a.png', 'going in', 'C-v', 'copy a.png', 'C-v', 'copy a.png', 'C-v', 'mark 1'])
    expect(agent.pressed.map((time) => Math.round(time / 1_000))).toEqual([0, 1, 2])
    expect(other).toBe(1) // between our first try and our second
  })

  it('nothing in 15 s: not_taken, nothing pressed after it, left false', async () => {
    const agent = new Agent('codex')
    agent.starts = Infinity
    expect(await ended(put(agent, ['a.png']))).toEqual({ end: 'not_taken', left: false })
    expect(count(agent, 'C-v')).toBe(15)
    expect(count(agent, 'BSpace')).toBe(0)
    expect(now() - began).toBeLessThan(17_000)
  })

  it.each([1, 2, 15])('a question opens before press %i: that press is not made', async (press) => {
    const agent = new Agent('codex')
    agent.starts = Infinity
    let copies = 0
    const copy: PictureHands['copy'] = async (path) => {
      if (++copies === press) agent.ask('permission_open')
      return agent.hands.copy(path)
    }
    expect(await ended(put(agent, ['a.png'], { copy }))).toEqual({ end: 'question_open', left: press > 1, hold: 'permission_open' })
    expect(count(agent, 'C-v')).toBe(press - 1)
  })

  it('a question between two: question_open, left true, no Backspace', async () => {
    const agent = new Agent('codex')
    at(200, () => agent.ask('question_open')) // the first is in, the second waits for its 300 ms
    expect(await ended(put(agent, ['a.png', 'b.png']))).toEqual({ end: 'question_open', left: true, hold: 'question_open' })
    expect(agent.did).toEqual(['copy a.png', 'going in', 'C-v', 'mark 1'])
  })

  it('a question opens while it waits for its turn: question_open within 1 s, nothing copied, nothing pressed, and the next keeps its place', async () => {
    const agent = new Agent('codex'), order: string[] = []
    void clipboardTurn(() => ms(5_000), inTime())
    const going = put(agent, ['a.png'])
    void clipboardTurn(async () => { order.push('next') }, inTime())
    void clipboardTurn(async () => { order.push('last') }, inTime())
    at(1_500, () => agent.ask('permission_open'))
    expect(await ended(going)).toEqual({ end: 'question_open', left: false, hold: 'permission_open' })
    expect(now() - began).toBeLessThanOrEqual(2_500)
    expect(agent.did).toEqual([])
    await ended(ms(5_000))
    expect(order).toEqual(['next', 'last'])
  })

  it('a stranger copies before the mark: not_ours, taken out, left false', async () => {
    const agent = new Agent('claude')
    at(20, () => clipboard.put('stranger.png'))
    expect(await ended(put(agent, ['a.png']))).toEqual({ end: 'not_ours', left: false })
    expect(agent.did).toEqual(['copy a.png', 'going in', 'C-v', 'mark 1', 'BSpace'])
  })

  it('a stranger\'s words land in the box: not_ours, no key, left true', async () => {
    const agent = new Agent('codex')
    at(20, () => clipboard.put('their words'))
    expect(await ended(put(agent, ['a.png']))).toEqual({ end: 'not_ours', left: true })
    expect(count(agent, 'BSpace')).toBe(0)
  })

  it('a mark that comes after its try: ours if nobody copied since, else not_ours', async () => {
    const slow = new Agent('claude'), late = new Agent('claude')
    slow.takes = 1_010 // its try has looked its last at 1 s
    expect(await ended(put(slow, ['a.png']))).toEqual({ end: 'taken', marks: [1], clean: true })
    expect(count(slow, 'C-v')).toBe(1)
    began = now()
    late.takes = 6_000
    at(500, () => { void clipboardTurn(async () => { clipboard.put('of-another-agent.png') }, inTime()) }) // has its turn at 5 s
    expect(await ended(put(late, ['b.png']))).toEqual({ end: 'not_ours', left: false })
    expect(late.did).toEqual(['copy b.png', 'going in', 'C-v', 'mark 1', 'BSpace'])
  })

  // An agent that may drop a key gets a second one, and a slow one then has two for one picture. The first mark alone would
  // pass for right, and the second come behind the words, or into the person's next message.
  it('a mark 1.5 s after its key, from an agent that may drop one: shown twice, both taken out', async () => {
    const agent = new Agent('codex')
    agent.takes = 1_500
    expect(await ended(put(agent, ['a.png', 'b.png']))).toEqual({ end: 'shown_twice', left: false })
    expect(agent.did).toEqual(['copy a.png', 'going in', 'C-v', 'copy a.png', 'C-v', 'mark 1', 'mark 2', 'BSpace', 'BSpace'])
  })

  it.each([1_500, 14_500])('a mark %i ms after its key, from an agent that drops none: one key a picture, taken', async (takes) => {
    const agent = new Agent('claude')
    agent.takes = takes
    expect(await ended(put(agent, ['a.png', 'b.png']))).toEqual({ end: 'taken', marks: [1, 2], clean: true })
    expect(agent.did).toEqual(['copy a.png', 'going in', 'C-v', 'mark 1', 'copy b.png', 'C-v', 'mark 2'])
    expect(now() - began).toBeLessThan(2 * takes + 300)
  })

  it('an agent that drops no key shows no mark in 15 s: not_taken after that one key, left false', async () => {
    const agent = new Agent('claude')
    agent.starts = Infinity
    expect(await ended(put(agent, ['a.png']))).toEqual({ end: 'not_taken', left: false })
    expect(agent.did).toEqual(['copy a.png', 'going in', 'C-v'])
    expect(Math.round((now() - began) / 1_000)).toBe(15)
  })

  it('its 15 s are the key\'s: a long wait for the turn takes nothing off them', async () => {
    const agent = new Agent('claude')
    agent.takes = 6_000
    void clipboardTurn(() => ms(14_000), inTime())
    expect(await ended(put(agent, ['a.png']))).toEqual({ end: 'taken', marks: [1], clean: true })
    expect(count(agent, 'C-v')).toBe(1)
  })

  // Given back after a second, the turn would let the second copy before the first has taken its own: both messages fail.
  it('two agents on a slow computer, the first shows its picture after 3 s: both get theirs', async () => {
    const one = new Agent('claude'), two = new Agent('claude')
    one.takes = 3_000
    const [first, second] = await ended(Promise.all([put(one, ['a.png']), put(two, ['b.png'])]))
    expect([first, second]).toEqual([{ end: 'taken', marks: [1], clean: true }, { end: 'taken', marks: [1], clean: true }])
    expect([one.pictures, two.pictures]).toEqual([['a.png'], ['b.png']])
  })

  // Another agent's pictures would stand still for as long as this one is slow.
  it('a mark later than 5 s is waited for outside the turn', async () => {
    const agent = new Agent('claude')
    agent.takes = 8_000
    let other = 0
    at(500, () => { void clipboardTurn(async () => { other = now() - began }, inTime()) })
    expect(await ended(put(agent, ['a.png']))).toEqual({ end: 'taken', marks: [1], clean: true })
    expect(other).toBeGreaterThanOrEqual(5_000)
    expect(other).toBeLessThan(5_200)
  })

  it('a turn that is over before those 5 s, after a slow copy: a mark after another\'s copy is not_ours', async () => {
    const agent = new Agent('claude')
    agent.copyMs = 11_000
    agent.takes = 4_500
    let other = 0
    at(500, () => { void clipboardTurn(async () => { other = now() - began; clipboard.put('of-another-agent.png') }, inTime()) })
    expect(await ended(put(agent, ['a.png']))).toEqual({ end: 'not_ours', left: false })
    expect(other).toBe(15_000)
    expect(agent.did).toEqual(['copy a.png', 'going in', 'C-v', 'mark 1', 'BSpace'])
  })

  const asks = { happens: (agent: Agent) => agent.ask('permission_open'), end: { end: 'question_open', left: true, hold: 'permission_open' } }
  const stops = { happens: (agent: Agent) => { agent.goes = false }, end: { end: 'stopped', left: true } }
  it.each([
    ['a question opens', 'in the turn', 3_000, asks], ['a question opens', 'outside it', 7_000, asks],
    ['a Stop comes', 'in the turn', 3_000, stops], ['a Stop comes', 'outside it', 7_000, stops],
  ])('%s while that mark is waited for %s: ended at once, no key', async (_, __, time, { happens, end }) => {
    const agent = new Agent('claude')
    agent.takes = 9_000
    at(time, () => happens(agent))
    expect(await ended(put(agent, ['a.png']))).toEqual(end)
    expect(agent.did).toEqual(['copy a.png', 'going in', 'C-v'])
    expect(now() - began).toBeLessThan(time + 200)
  })

  // Told that nothing is left, the person writes on, and the stranger's picture goes out with their next message. Where only
  // words were copied none comes, and nobody can know: `left` is then said for nothing.
  it.each([
    ['comes 3 s after its key', 3_000, false], ['comes 6 s after it', 6_000, true], ['never comes', Infinity, true],
  ])('a stranger copies, and the mark %s: waited for until 5 s after the key, taken out or told', async (_, takes, left) => {
    const agent = new Agent('claude')
    if (takes === Infinity) agent.starts = takes
    else agent.takes = takes
    at(20, () => clipboard.put('stranger.png'))
    expect(await ended(put(agent, ['a.png']))).toEqual({ end: 'not_ours', left })
    expect(now() - began).toBeLessThan(5_200)
    expect(count(agent, 'BSpace')).toBe(left ? 0 : 1)
    await ended(ms(10_000))
    expect(agent.pictures).toEqual(takes === 6_000 ? ['stranger.png'] : [])
  })

  it.each([
    ['3 s', 3_000, false], ['6 s', 6_000, true],
  ])('a permission over the first picture, the second\'s mark comes %s after its key: both taken out, or none and told', async (_, takes, left) => {
    const agent = new Agent('claude')
    at(60, () => { agent.takes = takes })
    at(2_000, () => agent.ask('permission_open'))
    const hold = left ? 'draft_open' : 'permission_open'
    expect(await ended(put(agent, ['a.png', 'b.png']))).toEqual({ end: 'question_open', left, hold })
    expect(count(agent, 'C-v')).toBe(2)
    expect(count(agent, 'BSpace')).toBe(left ? 0 : 3)
  })

  it('something new without a mark, words Codex gave back too: unknown_mark, no key, left true', async () => {
    const agent = new Agent('codex')
    agent.starts = Infinity
    at(100, () => { agent.cells.push({ text: 'words given back' }); agent.draw() })
    expect(await ended(put(agent, ['a.png']))).toEqual({ end: 'unknown_mark', left: true })
    expect(count(agent, 'BSpace')).toBe(0)
  })

  it('the box changes before a later press: unknown_mark, that press is not made', async () => {
    const agent = new Agent('codex')
    at(200, () => agent.type('x'))
    expect(await ended(put(agent, ['a.png', 'b.png']))).toEqual({ end: 'unknown_mark', left: true })
    expect(agent.did).toEqual(['copy a.png', 'going in', 'C-v', 'mark 1'])
  })

  it('one mark goes as ours comes: unknown_mark', async () => {
    const agent = new Agent('codex')
    at(320, () => { agent.cells = []; agent.draw() })
    expect(await ended(put(agent, ['a.png', 'b.png']))).toEqual({ end: 'unknown_mark', left: true })
  })

  it('a draft of the person\'s stays: a failure presses no Backspace, left true', async () => {
    const agent = new Agent('claude')
    agent.type('half a sentence')
    at(20, () => clipboard.put('stranger.png'))
    expect(await ended(put(agent, ['a.png']))).toEqual({ end: 'not_ours', left: true })
    expect(count(agent, 'BSpace')).toBe(0)
  })

  it('a draft with nothing of ours in it: left false; with a picture taken: clean false', async () => {
    const agent = new Agent('codex')
    agent.type('half a sentence')
    agent.starts = 16_000
    expect(await ended(put(agent, ['a.png']))).toEqual({ end: 'not_taken', left: false })
    expect(await ended(put(agent, ['a.png']))).toEqual({ end: 'taken', marks: [1], clean: false })
  })

  // The person copies a picture of theirs and pastes it there as ours goes in: no telling which mark is whose.
  it('more marks than keys of ours: the person\'s own hand is in it, no key, left true', async () => {
    const agent = new Agent('claude')
    at(20, () => { clipboard.put('theirs.png'); agent.paste('theirs.png') })
    agent.takes = 40
    expect(await ended(put(agent, ['a.png']))).toEqual({ end: 'not_ours', left: true })
    expect(count(agent, 'BSpace')).toBe(0)
  })

  it('a Stop between two: no key after it', async () => {
    const agent = new Agent('codex')
    at(200, () => { agent.goes = false })
    expect(await ended(put(agent, ['a.png', 'b.png']))).toEqual({ end: 'stopped', left: true })
    expect(now() - began).toBeLessThan(300) // the Stop's own key waits for the pane
    expect(agent.did).toEqual(['copy a.png', 'going in', 'C-v', 'mark 1'])
  })

  it('a Stop as the picture is copied: no key, and not told that it goes in', async () => {
    const agent = new Agent('claude')
    agent.copyMs = 50
    at(20, () => { agent.goes = false })
    expect(await ended(put(agent, ['a.png']))).toEqual({ end: 'stopped', left: false })
    expect(agent.did).toEqual(['copy a.png'])
  })

  it('a Stop as a mark is awaited: ended at once, left true', async () => {
    const agent = new Agent('claude')
    agent.takes = 500
    at(100, () => { agent.goes = false })
    expect(await ended(put(agent, ['a.png']))).toEqual({ end: 'stopped', left: true })
    expect(now() - began).toBeLessThan(200)
  })

  it('a Stop while a mark may still come: left true, though the box shows nothing yet', async () => {
    const agent = new Agent('claude')
    agent.takes = 1_300
    at(20, () => clipboard.put('stranger.png'))
    at(1_100, () => { agent.goes = false })
    expect(await ended(put(agent, ['a.png']))).toEqual({ end: 'not_ours', left: true })
    expect(agent.did).toEqual(['copy a.png', 'going in', 'C-v'])
  })

  it('a Stop while it waits for its turn: nothing pressed, left false', async () => {
    const agent = new Agent('claude')
    void clipboardTurn(() => ms(5_000), inTime())
    at(500, () => { agent.goes = false })
    expect(await ended(put(agent, ['a.png']))).toEqual({ end: 'stopped', left: false })
    expect(now() - began).toBeLessThanOrEqual(1_500)
    expect(agent.did).toEqual([])
    await ended(ms(5_000))
  })

  it('60 s over all ten: too_long, and the turn is free', async () => {
    const agent = new Agent('claude')
    // Another agent's pictures, each at its longest, before each of ours.
    let others = true
    const other = (async () => { while (others) await clipboardTurn(() => ms(14_000), inTime()) })()
    const files = Array.from({ length: 10 }, (_, nth) => `${nth}.png`)
    expect(await ended(put(agent, files))).toEqual({ end: 'too_long', left: true })
    expect(now() - began).toBeLessThan(60_100)
    expect(agent.pictures).toEqual(files.slice(0, 4))
    expect(count(agent, 'BSpace')).toBe(0)
    others = false
    await ended(other)
  })

  it('two agents and the key at once: no write while another\'s mark is awaited', async () => {
    const one = new Agent('claude'), two = new Agent('codex'), terminal = new Agent('claude')
    one.takes = 400
    two.takes = 700
    const key = clipboardTurn(async ({ hold }) => {
      clipboard.put('of-the-key.png')
      hold(1_000)
      return terminal.hands.press('C-v', () => true)
    }, inTime())
    const [first, second] = await ended(Promise.all([put(one, ['a.png', 'b.png']), put(two, ['c.png', 'd.png']), key]))
    expect([first, second]).toEqual([{ end: 'taken', marks: [1, 2], clean: true }, { end: 'taken', marks: [1, 2], clean: true }])
    expect([one.pictures, two.pictures, terminal.pictures]).toEqual([['a.png', 'b.png'], ['c.png', 'd.png'], ['of-the-key.png']])
    const { journal } = clipboard
    expect(journal).toHaveLength(10)
    for (let nth = 0; nth < journal.length; nth += 2) expect(journal[nth + 1]).toBe(journal[nth]!.replace('copy', 'mark'))
  })

  it('a look that hangs: the next agent goes after 15 s, and this one presses nothing more', async () => {
    const agent = new Agent('claude'), next = new Agent('codex')
    let looks = 0
    const look = async (): Promise<PictureLook> => { if (++looks === 2) await ms(20_000); return agent.hands.look() }
    const going = put(agent, ['a.png'], { look }), after = put(next, ['b.png'])
    expect(await ended(after)).toEqual({ end: 'taken', marks: [1], clean: true })
    expect(Math.round((now() - began) / 1_000)).toBe(15)
    expect(await ended(going)).toEqual({ end: 'untouched', reason: 'screen_unreadable' })
    expect(count(agent, 'C-v')).toBe(0)
  })

  // Its key would take the picture of whoever has the clipboard by then.
  it('a copy that hangs past its turn: no key, however fresh the look after it', async () => {
    const agent = new Agent('claude'), next = new Agent('codex')
    agent.copyMs = 15_100
    next.takes = 500
    const going = put(agent, ['a.png']), after = put(next, ['b.png'])
    expect(await ended(going)).toEqual({ end: 'untouched', reason: 'screen_unreadable' })
    expect(agent.did).toEqual(['copy a.png'])
    expect((await ended(after)).end).toBe('not_ours') // that late copy lies over its own
  })

  it('a first look that hangs past its turn: nothing copied over the next one\'s picture', async () => {
    const agent = new Agent('claude')
    const look = async (): Promise<PictureLook> => { await ms(20_000); return agent.hands.look() }
    expect(await ended(put(agent, ['a.png'], { look }))).toEqual({ end: 'untouched', reason: 'screen_unreadable' })
    expect(clipboard.journal).toEqual([])
  })

  it('a screen not read: looked at again, no key till it is; 15 s of it and nothing was pressed', async () => {
    const agent = new Agent('claude')
    agent.hidden = true
    at(1_500, () => { agent.hidden = false })
    expect(await ended(put(agent, ['a.png']))).toEqual({ end: 'taken', marks: [1], clean: true })
    expect(agent.pressed).toHaveLength(1)
    expect(agent.pressed[0]).toBeGreaterThanOrEqual(1_500)
    agent.hidden = true
    expect(await ended(put(agent, ['a.png']))).toEqual({ end: 'untouched', reason: 'prompt_hidden' })
    expect(agent.pressed).toHaveLength(1)
  })

  it('a screen not read for a whole try after the key: the next look finds the mark, no second key', async () => {
    const agent = new Agent('claude')
    at(20, () => { agent.hidden = true })
    at(1_015, () => { agent.hidden = false })
    expect(await ended(put(agent, ['a.png']))).toEqual({ end: 'taken', marks: [1], clean: true })
    expect(agent.did).toEqual(['copy a.png', 'going in', 'C-v', 'mark 1'])
  })

  it('a stranger copies and the screen is not read as the mark comes: taken out once it is', async () => {
    const agent = new Agent('claude')
    at(20, () => { clipboard.put('stranger.png'); agent.hidden = true })
    at(1_200, () => { agent.hidden = false })
    expect(await ended(put(agent, ['a.png']))).toEqual({ end: 'not_ours', left: false })
    expect(agent.did).toEqual(['copy a.png', 'going in', 'C-v', 'mark 1', 'BSpace'])
  })

  it.each<[string, (agent: Agent) => void, PutPictures]>([
    ['a question opens', (agent) => agent.ask('permission_open'), { end: 'question_open', left: true, hold: 'permission_open' }],
    ['a Stop comes', (agent) => { agent.goes = false }, { end: 'stopped', left: true }],
    ['the person takes the first out', (agent) => { agent.cells = []; agent.draw() }, { end: 'unknown_mark', left: true }],
    ['the screen is not read any more', (agent) => { agent.hidden = true }, { end: 'taken', marks: [1], clean: true }],
  ])('two keys for one picture, and %s while the second mark may still come', async (_, happens, end) => {
    const agent = new Agent('codex')
    agent.starts = 500
    at(2_000, () => happens(agent))
    expect(await ended(put(agent, ['a.png']))).toEqual(end)
    expect(agent.did).toEqual(['copy a.png', 'going in', 'C-v', 'copy a.png', 'C-v', 'mark 1'])
  })

  it('a key refused before anything was pressed: untouched, in its own words; a later one is tried again', async () => {
    const agent = new Agent('claude')
    const refuses = (nth: number): PictureHands['press'] => {
      let keys = 0
      return async (key, allowed) => ++keys === nth ? terminalActionNotStarted(TERMINAL_LEASE_REFUSED) : agent.hands.press(key, allowed)
    }
    expect(await ended(put(agent, ['a.png'], { press: refuses(1) }))).toEqual({ end: 'untouched', reason: TERMINAL_LEASE_REFUSED })
    expect(agent.pressed).toEqual([])
    expect(await ended(put(agent, ['a.png', 'b.png'], { press: refuses(2) }))).toEqual({ end: 'taken', marks: [1, 2], clean: true })
  })

  // The pane's lease can take seconds to check, and the screen the key was meant for is gone by then.
  it('a key held up for a second since its look does not go in: looked at again, and the message is told once', async () => {
    const agent = new Agent('claude')
    agent.keyMs = 1_000
    at(500, () => { agent.keyMs = 0 })
    expect(await ended(put(agent, ['a.png']))).toEqual({ end: 'taken', marks: [1], clean: true })
    expect(agent.did).toEqual(['copy a.png', 'going in', 'copy a.png', 'C-v', 'mark 1'])
  })

  it.each<[string, OsClipboardImageResult]>([
    ['not written', { state: 'failed', reason: 'no' }],
    ['written, and nobody can say whose it is later', { state: 'written', done: () => {} }],
  ])('the clipboard %s: clipboard_failed, the one before it taken out', async (_, result) => {
    const agent = new Agent('claude')
    const copy: PictureHands['copy'] = async (path) => path === 'b.png' ? result : agent.hands.copy(path)
    expect(await ended(put(agent, ['b.png'], { copy }))).toEqual({ end: 'clipboard_failed', left: false })
    expect(await ended(put(agent, ['a.png', 'b.png'], { copy }))).toEqual({ end: 'clipboard_failed', left: false })
    expect(agent.did).toEqual(['copy a.png', 'going in', 'C-v', 'mark 1', 'BSpace'])
  })

  // A throw would have the whole message written again, and what is in already with it.
  it('what throws ends nothing in a throw: a look is looked again, a key may have gone in, a copy is a failed one', async () => {
    const agent = new Agent('claude')
    const throwsOnce = <T extends unknown[], R>(call: (...args: T) => Promise<R>, nth: number) => {
      let calls = 0
      return async (...args: T): Promise<R> => { if (++calls === nth) throw new Error('no answer'); return call(...args) }
    }
    expect(await ended(put(agent, ['a.png'], { look: throwsOnce(agent.hands.look, 1) }))).toEqual({ end: 'taken', marks: [1], clean: true })
    const press: PictureHands['press'] = async (key, allowed) => { await agent.hands.press(key, allowed); throw new Error('no answer') }
    expect(await ended(put(agent, ['b.png'], { press }))).toEqual({ end: 'taken', marks: [1, 2], clean: false })
    expect(await ended(put(agent, ['c.png'], { copy: throwsOnce(agent.hands.copy, 1) }))).toEqual({ end: 'clipboard_failed', left: false })
  })

  it.each([1_500, 6_000])('nor does a clipboard that throws as a mark %i ms late is asked about', async (takes) => {
    const agent = new Agent('claude')
    agent.takes = takes
    const stillOurs = async (): Promise<boolean> => { if (agent.cells.length) throw new Error('no answer'); return true }
    const copy: PictureHands['copy'] = async (path) => {
      const copied = await agent.hands.copy(path)
      return copied.state === 'written' ? { ...copied, stillOurs } : copied
    }
    expect(await ended(put(agent, ['a.png'], { copy }))).toEqual({ end: 'clipboard_failed', left: false })
    expect(agent.did).toEqual(['copy a.png', 'going in', 'C-v', 'mark 1', 'BSpace'])
  })
})

describe('pictures taken out again', () => {
  /** Claude Code, so many marks in its box, and its permission over them. */
  const underItsRow = (marks: number): Agent => {
    const agent = new Agent('claude')
    for (let nth = 0; nth < marks; nth++) agent.paste(`${nth}.png`)
    agent.ask('permission_open')
    agent.log.length = 0
    return agent
  }

  it('Claude Code\'s permission over the box with a mark: taken out, a look before each Backspace, left false', async () => {
    const agent = new Agent('claude')
    at(60, () => agent.ask('permission_open')) // one is in, the second about to be
    expect(await ended(put(agent, ['a.png', 'b.png']))).toEqual({ end: 'question_open', left: false, hold: 'permission_open' })
    expect(count(agent, 'BSpace')).toBeGreaterThan(0)
    for (const [nth, step] of agent.log.entries()) if (step === 'BSpace') expect(agent.log[nth - 1]).toBe('look')
    expect(agent.cells).toEqual([])
  })

  it('that permission as our key is on its way: its mark is waited for, then taken out', async () => {
    const agent = new Agent('claude')
    at(20, () => agent.ask('permission_open'))
    expect(await ended(put(agent, ['a.png']))).toEqual({ end: 'question_open', left: false, hold: 'permission_open' })
    expect(agent.did).toEqual(['copy a.png', 'going in', 'C-v', 'mark 1', 'BSpace'])
  })

  it('that row goes before the last Backspace: no key after it', async () => {
    const agent = underItsRow(2)
    const press: PictureHands['press'] = async (key, allowed) => {
      const result = await agent.hands.press(key, allowed)
      if (count(agent, 'BSpace') === 2) agent.ask(null)
      return result
    }
    expect(await ended(takeOut(true, { ...agent.hands, press }))).toBe(false)
    expect(count(agent, 'BSpace')).toBe(2)
    expect(agent.pictures).toEqual(['0.png'])
  })

  // What a person would lose: the mark is gone, so the permission has the keys, but the screen shows the box as it was for
  // 0.8 s more. A key pressed on what that old screen shows goes to a permission the person has not read. Claude Code 2.1.358
  // does nothing with a Backspace there; a version that takes it for an answer would decide for them whether a command runs.
  it('the screen is a frame late: the mark is gone and the permission has the keys, the look still shows the old box for 800 ms: no second key', async () => {
    const agent = underItsRow(1)
    agent.behind = 800
    expect(await ended(takeOut(true, agent.hands))).toBe(true)
    expect(agent.did).toEqual(['BSpace'])
    expect(agent.answered).toEqual([])
    expect(now() - began).toBeGreaterThanOrEqual(800)
  })

  it('a late screen at every key: each waits for the one before it to show', async () => {
    const agent = underItsRow(3)
    agent.behind = 800
    expect(await ended(takeOut(true, agent.hands))).toBe(true)
    expect(agent.did).toEqual(Array(5).fill('BSpace'))
    for (let nth = 1; nth < 5; nth++) expect(agent.pressed[nth]! - agent.pressed[nth - 1]!).toBeGreaterThanOrEqual(800)
  })

  it('a Backspace that takes a space: the cursor is further back, so the next goes', async () => {
    const agent = underItsRow(2)
    expect(await ended(takeOut(true, agent.hands))).toBe(true)
    expect(agent.did).toEqual(['BSpace', 'BSpace', 'BSpace']) // a mark, the space before it, a mark
  })

  it('Codex sets no space and shows no cursor: one press a mark', async () => {
    const agent = new Agent('codex')
    for (const picture of ['a.png', 'b.png', 'c.png']) agent.paste(picture)
    expect(await ended(takeOut(true, agent.hands))).toBe(true)
    expect(count(agent, 'BSpace')).toBe(3)
  })

  it('nothing changes within 1 s: no key after it, left true, the marks stay', async () => {
    const agent = underItsRow(2)
    let keys = 0
    const press = async (): Promise<TerminalActionResult> => { keys++; return TERMINAL_ACTION_SUCCEEDED }
    expect(await ended(takeOut(true, { ...agent.hands, press }))).toBe(false)
    expect(keys).toBe(1)
    expect(now() - began).toBeLessThan(1_200)
    expect(agent.pictures).toHaveLength(2)
  })

  it('the last mark goes and the permission stands in the box\'s place: out, left false, hold permission_open', async () => {
    const agent = underItsRow(1)
    expect(await ended(takeOut(true, agent.hands))).toBe(true)
    expect(await ended(agent.hands.look())).toEqual({ hold: 'permission_open', box: null })
    expect(agent.did).toEqual(['BSpace'])
  })

  it('ten marks and their spaces taken out under that row: under 4 s', async () => {
    const agent = underItsRow(10)
    Object.assign(agent, { behind: 60, lookMs: 30, keyMs: 15 })
    expect(await ended(takeOut(true, agent.hands))).toBe(true)
    expect(count(agent, 'BSpace')).toBe(19)
    expect(now() - began).toBeLessThan(4_000) // an answer from the phone waits 5 s for the pane
  })

  it('a permission that opens as the marks are taken out: they go all the same, the keys are the box\'s', async () => {
    const agent = underItsRow(2)
    agent.ask(null)
    at(10, () => agent.ask('permission_open'))
    agent.behind = 40
    expect(await ended(takeOut(true, agent.hands))).toBe(true)
    expect(agent.cells).toEqual([])
  })

  it('that row over a box with a mark and one letter more: no key, left true', async () => {
    const agent = underItsRow(1)
    agent.type('x')
    expect(await ended(takeOut(true, agent.hands))).toBe(false)
    expect(agent.did).toEqual([])
  })

  it('a permission without that row: no key, left true', async () => {
    const agent = new Agent('codex')
    agent.paste('a.png')
    agent.ask('permission_open')
    expect(await ended(takeOut(true, agent.hands))).toBe(false)
    expect(count(agent, 'BSpace')).toBe(0)
  })

  it('a box that held something before: no key, no look', async () => {
    const agent = underItsRow(1)
    expect(await takeOut(false, agent.hands)).toBe(false)
    expect(agent.log).toEqual([])
  })

  it('a Stop between two Backspaces, and as one waits to show: no key after it', async () => {
    const agent = underItsRow(2)
    agent.behind = 500
    at(700, () => { agent.goes = false })
    expect(await ended(takeOut(true, agent.hands))).toBe(false)
    expect(count(agent, 'BSpace')).toBe(2)
    expect(now() - began).toBeLessThan(800)
  })

  it('a Stop while a Backspace waits for the pane: it does not go in', async () => {
    const agent = underItsRow(1)
    agent.keyMs = 500
    at(100, () => { agent.goes = false })
    expect(await ended(takeOut(true, agent.hands))).toBe(false)
    expect(agent.did).toEqual([])
  })

  it('a Backspace held up for a second since its look does not go in', async () => {
    const agent = underItsRow(1)
    agent.keyMs = 1_000
    expect(await ended(takeOut(true, agent.hands))).toBe(false)
    expect(agent.did).toEqual([])
  })
})

describe('whatever a screen, a stranger and a person do', () => {
  /** The same numbers for the same seed, 0 to 1. */
  const numbers = (seed: number) => {
    let state = seed * 0x9E3779B1 | 0
    return () => {
      state = state + 0x6D2B79F5 | 0
      let x = Math.imul(state ^ state >>> 15, 1 | state)
      x = x + Math.imul(x ^ x >>> 7, 61 | x) ^ x
      return ((x ^ x >>> 14) >>> 0) / 4_294_967_296
    }
  }

  /** Two agents at once, everything that may happen to them from one seed. What broke, and how each ended. */
  async function order(seed: number): Promise<{ wrong: string[]; ends: string[] }> {
    const next = numbers(seed), chance = (of: number) => next() < of, upTo = (most: number) => Math.floor(next() * most)
    const wrong: string[] = [], ends: string[] = []
    began = now()
    clipboard = new Clipboard()
    agents = []
    const going = (['claude', 'codex'] as const).map(async (engine) => {
      const agent = new Agent(engine)
      const files = Array.from({ length: 1 + upTo(3) }, (_, nth) => `${engine}-${nth}.png`)
      // Codex's key and the screen behind it take under 2 s together: past that nobody waits for a second mark any more. Claude
      // Code's mark comes within its 15 s.
      const slowest = engine === 'codex' ? 1_000 : 14_000
      Object.assign(agent, { takes: chance(0.2) ? upTo(slowest) : 10 + upTo(80), behind: chance(0.3) ? upTo(800) : upTo(60),
        starts: chance(0.2) ? upTo(4_000) : 0, lookMs: upTo(40), keyMs: upTo(40), copyMs: upTo(100) })
      if (chance(0.15)) agent.type('a draft')
      if (chance(0.3)) at(upTo(2_500), () => agent.ask('permission_open'))
      if (chance(0.15)) at(upTo(4_000), () => agent.ask(null))
      if (chance(0.15)) at(upTo(3_000), () => agent.type('x'))
      let stoppedAt = Infinity
      if (chance(0.15)) at(upTo(2_500), () => { agent.goes = false; stoppedAt = now() - began })
      const result = await put(agent, files)
      ends.push(result.end)
      if (count(agent, 'BSpace')) ends.push('Backspaces')
      await ms(15_000) // whatever was still on its way: nothing is left means that no mark comes any more either
      const { pictures } = agent
      if (result.end === 'taken' && pictures.join() !== files.join()) wrong.push(`taken, with ${pictures.join()} for ${files.join()}`)
      if ((result.end === 'untouched' || (result.end !== 'taken' && !result.left)) && pictures.length) wrong.push(`${result.end}, nothing left, with ${pictures.join()}`)
      if (agent.answered.length) wrong.push(`a key where none belongs: ${agent.answered.join()}`)
      if (agent.pressed.some((time) => time > stoppedAt)) wrong.push('a key after the Stop')
      if (engine === 'claude' && count(agent, 'C-v') > files.length) wrong.push('a second key into an agent that drops none')
    })
    for (let strangers = upTo(3); strangers; strangers--) at(upTo(2_500), () => clipboard.put(chance(0.5) ? 'stranger.png' : 'their words'))
    await ended(Promise.all(going))
    if (!free()) wrong.push('the turn was not given back')
    if (clipboard.kept) wrong.push('a copy was not let go')
    return { wrong, ends }
  }

  it('no key where none belongs, never another\'s picture or one twice, and what is told is so', async () => {
    const wrong: string[] = [], ends = new Set<string>()
    for (let seed = 1; seed <= 300; seed++) {
      const { wrong: broke, ends: ended } = await order(seed)
      wrong.push(...broke.map((what) => `seed ${seed}: ${what}`))
      for (const end of ended) ends.add(end)
    }
    expect(wrong).toEqual([])
    // It met them all, or it shows nothing.
    expect([...ends].sort()).toEqual(['Backspaces', 'not_ours', 'not_taken', 'question_open', 'shown_twice', 'stopped', 'taken', 'unknown_mark'])
  })
})
