import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CLOCK_SLACK_MS, UPDATE_WAIT_MAX_MS, VOICE_MAX_MS, VOICE_OPEN_FILE, VoiceOpenFile, VoiceWait, voiceMessageOpen } from './voiceOpen.js'

const T0 = 1_800_000_000_000
let dir = '', file = '', now = T0, lines: string[] = []
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'voice-open-'))
  file = join(dir, VOICE_OPEN_FILE)
  now = T0
  lines = []
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const clock = () => now
const log = (line: string) => { lines.push(line) }
const open = (alive: (pid: number) => boolean = () => true) => voiceMessageOpen(file, { clock, alive })
const writer = (path = file) => new VoiceOpenFile({ file: path, pid: 4242, clock, log })
const dialA = {}, dialB = {}

describe('the file that says a voice message is open', () => {
  it('names the process and a time, and nothing else; gone once the message ended', async () => {
    const voices = writer()
    voices.set(dialA, 5_000)
    await voices.written()
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ pid: 4242, until: T0 + 5_000 })
    expect(open()).toBe(true)
    voices.set(dialA, 0)
    await voices.written()
    expect(existsSync(file)).toBe(false)
    expect(open()).toBe(false)
  })

  it('with two dials the latest time counts, until both ended', async () => {
    const voices = writer()
    voices.set(dialA, 5_000)
    voices.set(dialB, 60_000)
    voices.set(dialA, 0)
    await voices.written()
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ pid: 4242, until: T0 + 60_000 })
    voices.set(dialB, 0)
    await voices.written()
    expect(existsSync(file)).toBe(false)
  })

  it('a start clears a file an earlier process left behind', async () => {
    writeFileSync(file, JSON.stringify({ pid: 1, until: T0 + 5_000 }))
    await writer().written()
    expect(existsSync(file)).toBe(false)
  })

  it('returns before anything is written, and ends on the last of several changes', async () => {
    const voices = writer()
    await voices.written()
    voices.set(dialA, 5_000)
    expect(existsSync(file)).toBe(false)
    voices.set(dialA, 0)
    voices.set(dialA, 9_000)
    await voices.written()
    expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ until: T0 + 9_000 })
  })

  it('a change told as the last write ends is written too', async () => {
    const voices = writer()
    await voices.written()
    voices.set(dialA, 5_000)
    // The moment written() resolves, and the turns just after it.
    for (let i = 0; i < 5; i++) {
      await voices.written()
      voices.set(dialA, 6_000 + i)
      await voices.written()
      expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ until: T0 + 6_000 + i })
    }
  })

  it('a write that fails is one log line with no path, and throws nothing', async () => {
    writeFileSync(join(dir, 'not-a-folder'), '')
    const voices = writer(join(dir, 'not-a-folder', VOICE_OPEN_FILE))
    await voices.written()
    lines.length = 0
    expect(() => voices.set(dialA, 5_000)).not.toThrow()
    await voices.written()
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatch(/^cable: an update will not wait for this voice message · /)
    expect(lines[0]).not.toContain(dir)
  })
})

describe('whether a message is open, as the updater reads it', () => {
  const say = (value: unknown) => writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value))
  it.each<[string, unknown]>([
    ['its time is over', { pid: 4242, until: T0 }],
    ['its time is further off than any message runs', { pid: 4242, until: T0 + VOICE_MAX_MS + CLOCK_SLACK_MS + 1 }],
    ['it is not JSON', '{'], ['it is null', 'null'], ['it is a list', '[]'],
    ['it has no pid', { until: T0 + 5_000 }], ['its pid is no pid', { pid: -1, until: T0 + 5_000 }],
    ['its time is no number', { pid: 4242, until: 'soon' }],
    ['it is longer than ours can be', { pid: 4242, until: T0 + 5_000, more: 'x'.repeat(2_000) }],
  ])('no: %s', (_, value) => {
    say(value)
    expect(open()).toBe(false)
  })

  it('no: there is no file, it cannot be read, or its process is gone', () => {
    expect(open()).toBe(false)
    say({ pid: 4242, until: T0 + 5_000 })
    expect(open((pid) => pid !== 4242)).toBe(false)
    rmSync(file)
    mkdirSync(file)
    expect(open()).toBe(false)
  })

  it('yes: up to the longest a message runs, with this process\'s own check of the pid', () => {
    say({ pid: process.pid, until: T0 + VOICE_MAX_MS })
    expect(voiceMessageOpen(file, { clock })).toBe(true)
    // The clock was set back a little since.
    now -= CLOCK_SLACK_MS
    expect(voiceMessageOpen(file, { clock })).toBe(true)
  })
})

describe('the wait of an update for a voice message', () => {
  const MINUTE = 60_000
  const make = (isOpen: () => boolean, everyMs = MINUTE) => new VoiceWait({ open: isOpen, clock, log, everyMs })
  /** Asks at every check for [ms], and answers the last. */
  const asked = (wait: VoiceWait, what: string, ms: number) => {
    let held = true
    for (const end = now + ms; now < end;) { now = Math.min(end, now + MINUTE); held = wait.holds(what) }
    return held
  }

  it('says once that each build waits, and once that it goes on', () => {
    let speaking = true
    const wait = make(() => speaking)
    expect(wait.holds('0.8.4')).toBe(true)
    now += 60_000
    expect(wait.holds('0.8.4')).toBe(true)
    speaking = false
    expect(wait.holds('0.8.4')).toBe(false)
    expect(wait.holds('0.8.4')).toBe(false)
    expect(lines).toEqual(['[update] 0.8.4 is ready — waiting for a voice message to end', '[update] the voice message ended — going on'])
  })

  it('says nothing when no message is open', () => {
    expect(make(() => false).holds('0.8.4')).toBe(false)
    expect(lines).toEqual([])
  })

  it('goes on after 30 minutes of message after message, whichever build waits', () => {
    const wait = make(() => true)
    expect(wait.holds('0.8.4')).toBe(true)
    expect(asked(wait, '0.8.5', UPDATE_WAIT_MAX_MS - 1)).toBe(true)
    now += 1
    expect(wait.holds('0.8.5')).toBe(false)
    expect(wait.holds('0.8.5')).toBe(false)
    expect(UPDATE_WAIT_MAX_MS).toBe(30 * 60_000)
    expect(lines.at(-1)).toBe('[update] a voice message is still open after 30 min — going on')
    expect(lines).toHaveLength(3)
  })

  it('a wait that ended starts the next one afresh, and a clock set back does not lengthen it for good', () => {
    let speaking = true
    const wait = make(() => speaking)
    wait.holds('0.8.4')
    speaking = false
    wait.holds('0.8.4')
    speaking = true
    now += UPDATE_WAIT_MAX_MS
    expect(wait.holds('0.8.5')).toBe(true)
    now -= 24 * 3_600_000
    expect(wait.holds('0.8.5')).toBe(true)
    expect(asked(wait, '0.8.5', UPDATE_WAIT_MAX_MS)).toBe(false)
  })

  it('a wait nobody asked about for a while is over: a later message gets the whole time', () => {
    const wait = make(() => true)
    expect(wait.holds('0.8.4')).toBe(true)
    // The network was gone meanwhile.
    now += UPDATE_WAIT_MAX_MS
    expect(wait.holds('0.8.4')).toBe(true)
    expect(asked(wait, '0.8.4', UPDATE_WAIT_MAX_MS)).toBe(false)
  })

  it('checks set far apart are still one wait, and bounded', () => {
    const wait = make(() => true, 10 * MINUTE)
    expect(wait.holds('0.8.4')).toBe(true)
    now += 20 * MINUTE
    expect(wait.holds('0.8.4')).toBe(true)
    now += 10 * MINUTE
    expect(wait.holds('0.8.4')).toBe(false)
  })
})
