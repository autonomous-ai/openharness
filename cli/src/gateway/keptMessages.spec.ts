import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { KEEPS_ON, KeptMessages } from './keptMessages.js'
import { PasteDrops, type KeptMessage, type DropReservation } from './pasteDropFiles.js'

const MESSAGE = '0b8f6a52-3c1d-4e2f-9a7b-1c2d3e4f5a6b'
const OTHER = '1c9f7b63-4d2e-4f3a-8b8c-2d3e4f5a6b7c'
/** Who sent a message: its session's key. */
const PHONE = 'phone-key'
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2])

/** A store whose kept messages are counted as they end: what the holds do, without a disk. */
function fakeStore(answer: (text: string) => Omit<KeptMessage, 'ended'> | 'gone' | null = () => ({ words: 'hi\n/k/file-1-a.txt', pictures: ['/k/picture-1.png', '/k/picture-2.jpg'] })) {
  const ended = vi.fn()
  const takeKept = vi.fn((text: string) => {
    const kept = answer(text)
    return kept === null || kept === 'gone' ? kept : { ...kept, ended }
  })
  return { store: { takeKept } as unknown as PasteDrops, takeKept, ended }
}

function messages(store: PasteDrops | null) {
  const counted: string[] = []
  const kept = new KeptMessages((metric) => { counted.push(metric) })
  kept.store = store
  return { kept, counted }
}

const message = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({ agentId: 'a1', messageId: MESSAGE, content: 'hi\n/k/picture-1.png', engine: 'claude', ...extra })

afterEach(() => { vi.useRealTimers() })

describe('a phone\'s message that names kept files', () => {
  it('from the owner\'s phone goes on with its words and file paths, and its pictures checked', () => {
    const { store } = fakeStore()
    const { kept } = messages(store)
    expect(kept.message(message(), true, PHONE)).toEqual({ forward: { agentId: 'a1', messageId: MESSAGE, engine: 'claude', content: 'hi\n/k/file-1-a.txt', pictures: ['/k/picture-1.png', '/k/picture-2.jpg'] } })
  })

  it('with files and no picture goes on with no pictures key', () => {
    const { store } = fakeStore(() => ({ words: 'hi\n/k/file-1-a.txt', pictures: [] }))
    const { kept } = messages(store)
    expect(kept.message(message(), true, PHONE)).toEqual({ forward: { agentId: 'a1', messageId: MESSAGE, engine: 'claude', content: 'hi\n/k/file-1-a.txt' } })
  })

  it.each([
    ['anyone but the owner\'s phone', message({ pictures: ['/etc/passwd'] }), false],
    ['the owner\'s phone, naming no kept file', message({ pictures: ['/etc/passwd'], content: 'plain words' }), true],
    ['the owner\'s phone, with no messageId', message({ pictures: ['/etc/passwd'], messageId: undefined }), true],
    ['the owner\'s phone, with a messageId that is no UUID', message({ pictures: ['/etc/passwd'], messageId: 'm-1' }), true],
  ])('from %s goes on as it came, but never with the pictures it named itself', (_, payload, owner) => {
    const { store, takeKept } = fakeStore((text) => (text === 'plain words' ? null : { words: 'x', pictures: ['/k/p.png'] }))
    const { kept } = messages(store)
    const { pictures: _pictures, ...rest } = payload
    expect(kept.message(payload, owner, PHONE)).toEqual({ forward: rest })
    if (!owner || payload.messageId !== MESSAGE) expect(takeKept).not.toHaveBeenCalled()
  })

  it('with no store to look in goes on as it came, its own pictures dropped', () => {
    const { kept } = messages(null)
    expect(kept.message(message({ pictures: ['/x.png'] }), true, PHONE)).toEqual({ forward: message() })
  })

  it('whose files are gone is answered once, refused, and never goes on', () => {
    const { store } = fakeStore(() => 'gone')
    const { kept, counted } = messages(store)
    expect(kept.message(message(), true, PHONE)).toEqual({ answer: { messageId: MESSAGE, state: 'refused', message: 'The message could not be delivered to the agent.' } })
    expect(counted).toEqual(['paste_drops_message_gone'])
  })
})

describe('a kept message\'s hold', () => {
  it.each(['sent', 'refused', 'cancelled', 'unknown', 'in_prompt'])('ends on %s and counts it once by its engine', (state) => {
    const { store, ended } = fakeStore()
    const { kept, counted } = messages(store)
    kept.message(message(), true, PHONE)
    kept.outcome('a1', { messageId: MESSAGE, state })
    kept.outcome('a1', { messageId: MESSAGE, state })
    expect(ended).toHaveBeenCalledTimes(1)
    expect(counted).toEqual([`message_pictures_claude_${state}`])
  })

  it('does not end on waiting, nor on another message\'s outcome', () => {
    const { store, ended } = fakeStore()
    const { kept, counted } = messages(store)
    kept.message(message(), true, PHONE)
    kept.outcome('a1', { messageId: MESSAGE, state: 'waiting' })
    kept.outcome('a1', { messageId: OTHER, state: 'sent' })
    expect(ended).not.toHaveBeenCalled()
    expect(counted).toEqual([])
  })

  it('of an engine it has no counts for ends uncounted', () => {
    const { store, ended } = fakeStore()
    const { kept, counted } = messages(store)
    kept.message(message({ engine: undefined }), true, PHONE)
    kept.outcome('a1', { messageId: MESSAGE, state: 'sent' })
    expect(ended).toHaveBeenCalledTimes(1)
    expect(counted).toEqual([])
  })

  it('is one for the same messageId sent twice: the copy goes on as the first, and one outcome ends it', () => {
    const { store, takeKept, ended } = fakeStore()
    const { kept, counted } = messages(store)
    const first = kept.message(message(), true, PHONE)
    expect(kept.message(message(), true, PHONE)).toEqual(first)
    expect(takeKept).toHaveBeenCalledTimes(1)
    kept.outcome('a1', { messageId: MESSAGE, state: 'sent' })
    expect(ended).toHaveBeenCalledTimes(1)
    expect(counted).toEqual(['message_pictures_claude_sent'])
  })

  it.each([
    ['a guest', false, 'guest-key'],
    ['another of the owner\'s devices', true, 'other-key'],
  ])('is the sender\'s own: its messageId from %s is refused once there, never goes on, and leaves the hold', (_, owner, sender) => {
    const { store, takeKept, ended } = fakeStore()
    const { kept, counted } = messages(store)
    kept.message(message(), true, PHONE)
    expect(kept.message(message({ content: 'other words' }), owner, sender))
      .toEqual({ answer: { messageId: MESSAGE, state: 'refused', message: 'The message could not be delivered to the agent.' } })
    expect(takeKept).toHaveBeenCalledTimes(1)
    expect(ended).not.toHaveBeenCalled()
    // Its own sender's copy still goes on under the hold, and its outcome ends it.
    expect(kept.message(message(), true, PHONE)).toMatchObject({ forward: { pictures: ['/k/picture-1.png', '/k/picture-2.jpg'] } })
    kept.outcome('a1', { messageId: MESSAGE, state: 'sent' })
    expect(ended).toHaveBeenCalledTimes(1)
    expect(counted).toEqual(['message_pictures_claude_sent'])
  })

  it('does not end on an outcome for the same messageId to another agent', () => {
    const { store, ended } = fakeStore()
    const { kept } = messages(store)
    kept.message(message(), true, PHONE)
    kept.outcome('a2', { messageId: MESSAGE, state: 'sent' })
    expect(ended).not.toHaveBeenCalled()
    kept.outcome('a1', { messageId: MESSAGE, state: 'sent' })
    expect(ended).toHaveBeenCalledTimes(1)
  })

  it('ends with the gateway, uncounted', () => {
    const { store, ended } = fakeStore()
    const { kept, counted } = messages(store)
    kept.message(message(), true, PHONE)
    kept.message(message({ messageId: OTHER }), true, PHONE)
    kept.stop()
    expect(ended).toHaveBeenCalledTimes(2)
    expect(counted).toEqual([])
  })

  it('ends after a day at worst, when no outcome came', () => {
    vi.useFakeTimers()
    const { store, ended } = fakeStore()
    const { kept } = messages(store)
    kept.message(message(), true, PHONE)
    vi.advanceTimersByTime(24 * 60 * 60 * 1000 - 1)
    expect(ended).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(ended).toHaveBeenCalledTimes(1)
  })

  it('is at most 64: one more lets the oldest go', () => {
    const { store, ended } = fakeStore()
    const { kept } = messages(store)
    const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
    for (let n = 0; n < 64; n++) kept.message(message({ messageId: id(n) }), true, PHONE)
    expect(ended).not.toHaveBeenCalled()
    kept.message(message({ messageId: id(64) }), true, PHONE)
    expect(ended).toHaveBeenCalledTimes(1)
    // The oldest's outcome finds no hold; the newest's does.
    kept.outcome('a1', { messageId: id(0), state: 'sent' })
    expect(ended).toHaveBeenCalledTimes(1)
    kept.outcome('a1', { messageId: id(64), state: 'sent' })
    expect(ended).toHaveBeenCalledTimes(2)
  })
})

describe('a kept message that is a command', () => {
  const COMMANDS = "Commands can't take a picture. Send it on its own."
  /** A store that keeps one picture named on the message's last line; its words are the lines before. */
  const pictureStore = () => fakeStore((text) => ({ words: text.split('\n').slice(0, -1).join('\n'), pictures: ['/k/picture-1.png'] }))

  it.each(['/goal', '/GOAL x', '/compact', '/model opus'])('%s with a picture is refused once, held for nothing, and never goes on', (words) => {
    for (const engine of ['claude', 'codex']) {
      const { store, ended } = pictureStore()
      const { kept, counted } = messages(store)
      expect(kept.message(message({ engine, content: `${words}\n/k/picture-1.png` }), true, PHONE))
        .toEqual({ answer: { messageId: MESSAGE, state: 'refused', message: COMMANDS } })
      expect(ended).toHaveBeenCalledTimes(1)
      kept.outcome('a1', { messageId: MESSAGE, state: 'sent' })
      expect(ended).toHaveBeenCalledTimes(1)
      expect(counted).toEqual([])
    }
  })

  it.each(['/loop x', '/brainstorming x', '/mycommand x', '$skill x'])('%s with a picture goes on as any kept message', (words) => {
    const { store, ended } = pictureStore()
    const { kept } = messages(store)
    expect(kept.message(message({ content: `${words}\n/k/picture-1.png` }), true, PHONE)).toEqual({ forward: { ...message(), content: words, pictures: ['/k/picture-1.png'] } })
    expect(ended).not.toHaveBeenCalled()
  })

  it('/goal with no picture goes on as it came', () => {
    const { store } = fakeStore(() => null)
    const { kept } = messages(store)
    expect(kept.message(message({ content: '/goal ship it' }), true, PHONE)).toEqual({ forward: message({ content: '/goal ship it' }) })
  })
})

describe('with the store on disk', () => {
  let data: string
  beforeEach(() => { data = mkdtempSync(join(tmpdir(), 'kept-messages-')) })
  afterEach(() => rmSync(data, { recursive: true, force: true }))

  async function keep(drops: PasteDrops): Promise<string> {
    const reservation = await drops.reserve(PNG.byteLength)
    return (reservation as DropReservation).write('picture', PNG)
  }

  it('a linked path is gone: refused, never followed', async () => {
    const drops = new PasteDrops(data)
    await keep(drops)
    const folder = join(data, 'kept-files')
    const outside = join(data, 'outside.png')
    writeFileSync(outside, PNG, { mode: 0o600 })
    const link = join(folder, 'picture-0b8f6a52-3c1d-4e2f-9a7b-1c2d3e4f5a6b.png')
    symlinkSync(outside, link)
    const { kept } = messages(drops)
    expect(kept.message(message({ content: `look\n${link}` }), true, PHONE)).toMatchObject({ answer: { state: 'refused' } })
    drops.close()
  })

  it('a file kept before the gateway stopped is found by the next one, and the message goes whole', async () => {
    const before = new PasteDrops(data)
    const path = await keep(before)
    before.close()
    const after = new PasteDrops(data)
    const { kept } = messages(after)
    expect(kept.message(message({ content: `look\n${path}` }), true, PHONE)).toEqual({ forward: { ...message(), content: 'look', pictures: [path] } })
    after.close()
  })

  it('a file gone with the folder while the gateway was stopped comes back refused, never half', async () => {
    const before = new PasteDrops(data)
    const path = await keep(before)
    before.close()
    rmSync(join(data, 'kept-files'), { recursive: true, force: true })
    mkdirSync(join(data, 'kept-files'), { mode: 0o700 })
    const after = new PasteDrops(data)
    const { kept } = messages(after)
    expect(kept.message(message({ content: `look\n${path}` }), true, PHONE)).toMatchObject({ answer: { messageId: MESSAGE, state: 'refused' } })
    after.close()
  })
})

it('keeps on Linux alone until a Mac is proved', () => {
  expect(KEEPS_ON).toEqual(['linux'])
})
