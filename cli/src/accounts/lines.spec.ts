import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { inClock } from '../cable/quotaStop.js'
import { roundDrawable } from '../cable/roundGlyphs.js'
import { choiceWords, LABEL_MAX, LINE_MAX, type ChoiceMenu, type ChoiceParts, type ChoiceWords } from './lines.js'

/** What a dial says of an agent at its account's limit, from its state to the words. */
const { now: NOW, cases: CASES } = JSON.parse(readFileSync(new URL('./__fixtures__/lines.json', import.meta.url), 'utf8')) as
  { now: number; cases: ({ name: string; parts: ChoiceParts; menu?: ChoiceMenu } & Omit<ChoiceWords, 'times'>)[] }
/** A computer at UTC, on a 12-hour clock. */
const UTC = { h24: false, offsetMin: () => 0 }
const CHOICE: ChoiceParts = { engine: 'claude', show: 'choice', from: 'Personal', to: 'Work', computer: 'Mac Studio', resetsAt: Date.UTC(2026, 11, 14, 15, 45) }
/** As long as a name may be, and longer than any dial shows: 64 letters. */
const LONG = 'Research and development of the northern office and all its people'.slice(0, 64)
const bytes = (text: string): number => Buffer.byteLength(text, 'utf8')
const words = (over: Partial<ChoiceParts>, clock = UTC, menu?: ChoiceMenu): ChoiceWords => choiceWords({ ...CHOICE, ...over }, NOW, clock, menu)!

describe("a dial's words for an agent at its account's limit (#5661)", () => {
  it.each(CASES.map(({ name, ...of }) => [name, of] as const))('%s', (_, { parts, menu, line, opts }) => {
    expect(choiceWords(parts, NOW, UTC, menu)).toMatchObject({ line, opts })
  })

  it.each<ChoiceParts['show']>(['waiting', 'moving', 'moved'])('asks nothing while it is %s', (show) => {
    expect(choiceWords({ ...CHOICE, show }, NOW, UTC)).toBeNull()
  })

  it('asks nothing of an agent that has stopped: its own row says that', () => {
    expect(choiceWords({ ...CHOICE, show: 'refused', why: 'stopped' }, NOW, UTC)).toBeNull()
  })

  it('with only paused ones left: the limit of its own, and that the others are paused (#5904)', () => {
    expect(words({ show: 'none', paused: true })).toMatchObject({
      line: 'Personal hit its limit (resets 3:45 pm) · Others are paused', opts: [{ key: 'wait', label: 'Not now' }],
    })
  })

  it('refused as an agent asked for a paused account: that one is paused (#5904)', () => {
    expect(words({ show: 'refused', why: 'paused' }).line).toBe('Work is paused')
    expect(words({ show: 'refused', why: 'paused', to: undefined }).line).toBe('The other account is paused')
    // No press to it: the person keeps it out of every next.
    expect(words({ show: 'refused', why: 'paused' }).opts).toEqual([{ key: 'wait', label: 'Not now' }])
  })

  it('refused as its login no longer works there: to sign in there, as one signed out, and no press to it (#6030)', () => {
    expect(words({ show: 'refused', why: 'login_expired' })).toMatchObject({ line: 'Sign in to Work on Mac Studio', opts: [{ key: 'wait', label: 'Not now' }] })
    expect(words({ show: 'refused', why: 'login_expired', to: undefined, computer: '' }).line).toBe('Sign in')
  })

  it('refused as the conversation would not be there: that it keeps its own history, and no press to it (#6416)', () => {
    expect(words({ show: 'refused', why: 'history_apart' })).toMatchObject({ line: 'Work keeps its own history · Still on Personal', opts: [{ key: 'wait', label: 'Not now' }] })
    expect(words({ show: 'refused', why: 'history_apart', from: undefined, to: undefined }).line).toBe('The other account keeps its own history · Still on this account')
  })

  it("says each time in the clock it is given, the dial's own computer's", () => {
    const east = { h24: true, offsetMin: () => 420 }
    expect(words({}, east, { resets: CHOICE.resetsAt })).toEqual({
      line: 'Personal hit its limit (resets 22:45)',
      opts: [{ key: 'stop', label: 'Switch to Work' }, { key: 'wait', label: 'Wait till 22:45' }],
      times: [{ at: CHOICE.resetsAt, said: '22:45' }, { at: CHOICE.resetsAt, said: '22:45' }],
    })
  })
})

describe('words too long for a dial', () => {
  it('cuts the names to fit the clock of a dial on another computer too, where the time is longer', () => {
    const at = Date.UTC(2026, 11, 14, 15, 45), here = { h24: true, offsetMin: () => -10 * 60 }, there = { h24: false, offsetMin: () => -3 * 60 }
    const { line, times } = words({ from: LONG, to: LONG, commands: 12, resetsAt: at }, here)
    const told = inClock(line, times, NOW, there)
    expect(line).toContain('(resets 05:45)')
    expect(told).toMatch(/ hit its limit \(resets 12:45 pm\) · 12 commands will stop$/)
    expect(bytes(told)).toBeLessThanOrEqual(LINE_MAX)
  })

  it('cuts the names, never that background commands will stop', () => {
    const { line } = words({ from: LONG, to: LONG, commands: 12, resetsAt: Date.UTC(2026, 11, 28, 15, 45) })
    expect(bytes(line)).toBeLessThanOrEqual(LINE_MAX)
    expect(line).toMatch(/^Research.* hit its limit \(resets Dec 28 3:45 pm\) · 12 commands will stop$/)
  })

  it('cuts the names, never the computer to sign in on', () => {
    const { line } = words({ from: LONG, to: LONG, why: 'signed_out' })
    expect(bytes(line)).toBeLessThanOrEqual(LINE_MAX)
    expect(line).toMatch(/^R.* hit its limit \(resets 3:45 pm\) · Sign in to R.* on Mac Studio$/)
  })

  it.each<[string, Partial<ChoiceParts>, RegExp]>([
    ['the reset of the first', { show: 'none' }, / resets 3:45 pm$/],
    ['why it is still there', { show: 'refused', why: 'went_back' }, / did not start · Still on R.*$/],
    ['what the lab refused', { show: 'refused', why: 'lab_refused' }, /^Claude Code can't continue this conversation on Research/],
    ['a history of its own', { show: 'refused', why: 'history_apart' }, /^R.* keeps its own history · Still on R/],
  ])('cuts the names, never %s', (_, over, kept) => {
    const { line } = words({ from: LONG, to: LONG, ...over })
    expect(bytes(line)).toBeLessThanOrEqual(LINE_MAX)
    expect(line).toMatch(kept)
  })

  it('cuts no name that fits', () => {
    expect(words({ from: 'Northern office', commands: 2 }).line)
      .toBe('Northern office hit its limit (resets 3:45 pm) · 2 commands will stop')
  })

  // The dial keeps 41 bytes of a label and its end.
  it.each<[string, string, string]>([
    ['of letters', LONG, 'Switch to Research and development of the'],
    ['with letters of three bytes', 'Phòng nghiên cứu và phát triển phía bắc', 'Switch to Phòng nghiên cứu và phát'],
  ])('cuts the label of a name %s on a whole letter', (_, to, label) => {
    const [go] = words({ to }).opts
    expect(go!.label).toBe(label)
    expect(bytes(go!.label)).toBeLessThanOrEqual(LABEL_MAX)
  })

  it('cuts the way back too', () => {
    const [go] = words({ from: LONG, show: 'refused', why: 'lab_refused' }).opts
    expect(go!.label).toMatch(/^Go back to Research/)
    expect(bytes(go!.label)).toBeLessThanOrEqual(LABEL_MAX)
  })

  // The round dial refuses a whole question over one letter it cannot draw (roundGlyphs.ts).
  it('has no letter the round dial cannot draw', () => {
    const { line, opts } = words({ from: 'Nhà 🏠', to: '仕事' })
    for (const text of [line, ...opts.map(({ label }) => label)]) expect(text).toBe(roundDrawable(text))
    expect(line).toBe('Nhà ? hit its limit (resets 3:45 pm)')
    expect(opts[0]!.label).toBe('Switch to ??')
  })
})
