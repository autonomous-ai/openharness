import { mkdtempSync, readdirSync, rmSync, statSync, truncateSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { VoiceAccess } from '../chief/types.js'
import { Ahead } from './chiefAhead.js'
import { AWAY } from '../chief/standby.js'
import { usedUpSaid } from '../chief/usedUp.js'
import { KeptVoice } from './chiefKept.js'

const SENT = '[cheerful] Sent!', OUT = "I can't think right now."
let folder: string
let texts: string[]
let voiceId: string
let logs: string[]
/** What was asked of the voice service, and whether it answers. */
let asked: string[]
let works: boolean
let access: VoiceAccess | null
const soundOf = (text: string): Buffer => Buffer.from(Int16Array.from({ length: 400 }, (_, i) => (text.charCodeAt(i % text.length) * 40) % 9_000).buffer)
const service: VoiceAccess = { async *speak(text, _signal, its) {
  asked.push(its ? `${its}: ${text}` : text)
  if (!works) throw new Error('refused')
  const sound = soundOf(text)
  yield sound.subarray(0, 300)
  yield sound.subarray(300)
} }

beforeEach(() => {
  folder = join(mkdtempSync(join(tmpdir(), 'chief-kept-')), 'voice')
  texts = [SENT, OUT]; voiceId = 'first'; logs = []; asked = []; works = true; access = service
})
afterEach(() => { rmSync(join(folder, '..'), { recursive: true, force: true }) })

const kept = () => new KeptVoice({ folder, voice: async () => access, voiceId: async () => voiceId, texts: async () => texts, log: (line) => logs.push(line) })
const say = async (voice: KeptVoice, text: string): Promise<Buffer> => {
  const parts: Buffer[] = []
  for await (const part of voice.voice.speak(text, new AbortController().signal)) parts.push(part)
  return Buffer.concat(parts)
}

describe('sentences that need no voice service', () => {
  it('are made once, one after another, and said from this computer from then on, over a restart too', async () => {
    await kept().prepare()
    expect(asked).toEqual([SENT, OUT])
    asked = []
    works = false
    const after = kept()
    await after.prepare()
    expect((await say(after, SENT)).equals(soundOf(SENT))).toBe(true)
    access = null
    expect((await say(after, OUT)).equals(soundOf(OUT))).toBe(true)
    expect(asked).toEqual([])
    // The person's own folder, as all of Chief's are.
    expect([statSync(folder).mode & 0o777, ...readdirSync(folder).map((name) => statSync(join(folder, name)).mode & 0o777)]).toEqual([0o700, 0o600, 0o600])
    expect(logs).toEqual(['[chief] kept sentences · 2 of 2'])
  })

  it('are not asked for either where they are made ahead', async () => {
    const voice = kept()
    await voice.prepare()
    asked = []
    const ahead = new Ahead(async () => voice.voice)
    ahead.makes(SENT)
    const parts: Buffer[] = []
    for await (const part of ahead.over(voice.voice).speak(SENT, new AbortController().signal)) parts.push(part)
    expect([Buffer.concat(parts).equals(soundOf(SENT)), asked]).toEqual([true, []])
  })

  // Chief starts by itself where one was there lately (services/devices.ts), so each greeting is a sign of its own.
  it('their folder says when a Pro with Chief greeted last, whether or not any is made', async () => {
    const voice = kept(), greeted = (): number => { voice.greeted(); return Date.now() - statSync(folder).mtimeMs }
    expect(greeted()).toBeLessThan(5_000)
    expect(statSync(folder).mode & 0o777).toBe(0o700)
    const old = new Date(Date.now() - 86_400_000)
    utimesSync(folder, old, old)
    await voice.prepare()
    await voice.prepare()
    expect(greeted()).toBeLessThan(5_000)
  })

  it('that the day is used up is said by what was made before, where its own sound never was', async () => {
    const { away, unsentAway } = AWAY
    texts = [away.en, unsentAway.en]
    const one = kept()
    await one.prepare()
    asked = []; works = false
    expect(await say(one, usedUpSaid('en'))).toEqual(soundOf(away.en))
    expect(await say(one, usedUpSaid('en', { isUnsent: true }))).toEqual(soundOf(unsentAway.en))
    expect(asked).toEqual([])
    works = true; texts = [usedUpSaid('en')]
    await one.prepare()
    expect(await say(one, usedUpSaid('en'))).toEqual(soundOf(usedUpSaid('en')))
  })

  it('any other is the voice service\'s, and says so when there is none', async () => {
    const voice = kept()
    expect((await say(voice, 'The shop is open.')).equals(soundOf('The shop is open.'))).toBe(true)
    works = false
    await expect(say(voice, 'And now?')).rejects.toThrow('refused')
    access = null
    await expect(say(voice, 'And now?')).rejects.toMatchObject({ code: 'NO_VOICE' })
  })

  it('are Chief\'s alone: an agent says the very same words in its own voice, and the service is asked for it', async () => {
    const voice = kept()
    await voice.prepare()
    asked = []
    for await (const _ of voice.voice.speak(SENT, new AbortController().signal, 'an agent\'s')) { /* It speaks. */ }
    expect(asked).toEqual([`an agent's: ${SENT}`])
  })

  it('are made as soon as the service is seen to work, when it did not at first', async () => {
    works = false
    const voice = kept()
    await voice.prepare()
    // One that fails says that the next would too.
    expect(asked).toEqual([SENT])
    works = true
    await say(voice, 'The shop is open.')
    await vi.waitFor(() => expect(readdirSync(folder)).toHaveLength(2))
    asked = []
    await say(voice, 'And closed again.')
    await new Promise((resolve) => setImmediate(resolve))
    expect(asked).toEqual(['And closed again.'])
  })

  it('are made anew after a week, as the voice may be another; until that has worked the old one is said', async () => {
    await kept().prepare()
    for (const name of readdirSync(folder)) utimesSync(join(folder, name), new Date(), new Date(Date.now() - 8 * 86_400_000))
    asked = []
    works = false
    const voice = kept()
    await voice.prepare()
    expect(asked).toEqual([SENT])
    expect((await say(voice, SENT)).equals(soundOf(SENT))).toBe(true)
    works = true
    await voice.prepare()
    expect(asked).toEqual([SENT, SENT, OUT])
  })

  it('are one voice\'s: another says them once they are made with it, and the old ones go', async () => {
    await kept().prepare()
    const first = readdirSync(folder)
    voiceId = 'second'
    asked = []
    const voice = kept()
    await say(voice, SENT)
    expect(asked[0]).toBe(SENT)
    await voice.prepare()
    expect(readdirSync(folder)).toHaveLength(2)
    expect(readdirSync(folder).filter((name) => first.includes(name))).toEqual([])
    asked = []
    await say(voice, SENT)
    expect(asked).toEqual([])
  })

  it('go when their words are others', async () => {
    await kept().prepare()
    texts = [SENT, "I'm back."]
    asked = []
    const voice = kept()
    await voice.prepare()
    expect(asked).toEqual(["I'm back."])
    expect(readdirSync(folder)).toHaveLength(2)
    asked = []
    await say(voice, OUT)
    expect(asked).toEqual([OUT])
  })

  it('are made anew at once when they choose another language on the Pro', async () => {
    const voice = kept()
    await voice.prepare()
    texts = ['[cheerful] Đã gửi!']
    asked = []
    await voice.prepare()
    expect(asked).toEqual(['[cheerful] Đã gửi!'])
    asked = []
    await voice.prepare()
    expect(asked).toEqual([])
  })

  it('are no sound when the file is none', async () => {
    await kept().prepare()
    for (const name of readdirSync(folder)) truncateSync(join(folder, name), 0)
    asked = []
    await say(kept(), SENT)
    expect(asked[0]).toBe(SENT)
  })
})
