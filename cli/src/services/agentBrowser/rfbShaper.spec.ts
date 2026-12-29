import { afterEach, describe, expect, it, vi } from 'vitest'
import { LETTERS } from '../../../assets/browser/keymap.mjs'
import { RfbShaper, type TextAt, type TextOutcome } from './rfbShaper.js'
import { TEXT_MS } from './toolServers.js'

const relay = { quality: 3, compression: 6, fps: 5 }
const direct = { quality: 6, compression: 2, fps: 15 }

const handshake = [...Buffer.from('RFB 003.008\n'), 1, 1]
const s32 = (n: number) => [(n >> 24) & 255, (n >> 16) & 255, (n >> 8) & 255, n & 255]
const setEncodings = (encs: number[]) => [2, 0, encs.length >> 8, encs.length & 255, ...encs.flatMap(s32)]
const update = (incremental: 0 | 1, width = 1920) => [3, incremental, 0, 0, 0, 0, width >> 8, width & 255, 4, 56]
const key = [4, 1, 0, 0, 0, 0, 0, 0x61]
const pointer = [5, 1, 0, 10, 0, 20]
const cutText = (text: string) => [6, 0, 0, 0, ...s32(Buffer.byteLength(text)), ...Buffer.from(text)]

function rig(profile = relay) {
  let t = 0
  const timers: { at: number; fn: () => void }[] = []
  const out: number[][] = []
  const closes: [string, string][] = []
  const shaper = new RfbShaper(profile, () => t, (ms, fn) => { timers.push({ at: t + ms, fn }) })
  shaper.onOutput((bytes) => { out.push([...bytes]) })
  shaper.onClose((reason, violation) => { closes.push([reason, violation]) })
  /** The texts handed on, each with the answer the spec gives it. */
  const texts: { text: string; at: TextAt; given: AbortSignal; answer: (outcome: TextOutcome) => void; fail: (error: Error) => void }[] = []
  shaper.onText((text, at, given) => new Promise((answer, fail) => { texts.push({ text, at, given, answer, fail }) }))
  const push = (...messages: number[][]) => { shaper.push(Uint8Array.from(messages.flat())) }
  const advance = (ms: number) => {
    t += ms
    for (;;) {
      const due = timers.filter((timer) => timer.at <= t).sort((a, b) => a.at - b.at)[0]
      if (!due) return
      timers.splice(timers.indexOf(due), 1)
      due.fn()
    }
  }
  return { shaper, out, closes, texts, push, advance }
}

/** The private text message (#6424): type 200, padding, a big-endian length, then the UTF-8 bytes. */
const textMessage = (text: string | number[]) => {
  const bytes = typeof text === 'string' ? [...Buffer.from(text)] : text
  return [200, 0, bytes.length >> 8, bytes.length & 255, ...bytes]
}
const keyEvent = (down: 0 | 1, keysym: number) => [4, down, 0, 0, ...s32(keysym)]
/** Each code point pressed and released: Latin-1 as itself, others 0x01000000 + the code point. */
const keysOf = (keysyms: number[]) => keysyms.flatMap(keysym => [keyEvent(1, keysym), keyEvent(0, keysym)])
/** The left button pressed, and lifted, at a point of the screen. */
const press = (x: number, y: number) => [5, 1, x >> 8, x & 255, y >> 8, y & 255]
const lift = (x: number, y: number) => [5, 0, x >> 8, x & 255, y >> 8, y & 255]
/** The handed-on text's answer has reached the shaper. */
const settled = () => new Promise(done => setImmediate(done))

function opened(profile = relay) {
  const r = rig(profile)
  r.push(handshake)
  r.out.length = 0
  return r
}

describe('RfbShaper', () => {
  afterEach(() => { vi.useRealTimers() })

  it('the handshake passes through unchanged', () => {
    const r = rig()
    r.push(handshake.slice(0, 5))
    r.push(handshake.slice(5))
    expect(r.out.flat()).toEqual(handshake)

    // A client that answers 3.3 sends no security type: its handshake is the version and ClientInit only.
    const old = rig()
    old.push([...Buffer.from('RFB 003.003\n'), 1], key)
    expect(old.out).toEqual([[...Buffer.from('RFB 003.003\n'), 1], key])
  })

  it('SetEncodings quality and compression are replaced; other encodings keep their order', () => {
    const r = opened()
    // Tight, TightPNG, CopyRect, quality 9, compression 0, fine quality 95, subsampling 1X, LastRect, Raw.
    r.push(setEncodings([7, -260, 1, -23, -256, -417, -768, -224, 0]))
    expect(r.out).toEqual([setEncodings([7, -260, 1, -224, 0, -32 + 3, -256 + 6])])

    // A client that names no level still gets the profile's.
    r.push(setEncodings([7]))
    expect(r.out[1]).toEqual(setEncodings([7, -29, -250]))
  })

  it('SetEncodings drops continuous updates and extended mouse buttons', () => {
    const r = opened()
    r.push(setEncodings([7, -313, -316, -312]))
    expect(r.out).toEqual([setEncodings([7, -312, -29, -250])])
  })

  it('update requests are held to the frame interval; a newer one replaces a held one', () => {
    const r = opened()
    r.push(update(1, 1))
    expect(r.out).toEqual([update(1, 1)])
    r.advance(50)
    r.push(update(1, 2))
    r.advance(50)
    r.push(update(1, 3))
    expect(r.out).toHaveLength(1)
    r.advance(99)
    expect(r.out).toHaveLength(1)
    r.advance(1)
    expect(r.out).toEqual([update(1, 1), update(1, 3)])
    r.advance(250)
    r.push(update(1, 4))
    expect(r.out[2]).toEqual(update(1, 4))
  })

  it('a held full update request stays full when a newer incremental one replaces it', () => {
    const r = opened()
    r.push(update(1))
    r.push(update(0, 1))
    r.push(update(1, 2))
    r.advance(200)
    expect(r.out).toEqual([update(1), update(0, 2)])
  })

  it('keys, pointer and clipboard pass at once and in order, between held requests', () => {
    const r = opened()
    r.push(update(1, 1), update(1, 2), key, pointer, cutText('chào'))
    expect(r.out).toEqual([update(1, 1), key, pointer, cutText('chào')])
    r.advance(200)
    expect(r.out[4]).toEqual(update(1, 2))
  })

  it('messages split across chunks, and several in one chunk, parse the same', () => {
    const pixelFormat = [0, 0, 0, 0, 32, 24, 0, 1, 0, 255, 0, 255, 0, 255, 0, 8, 16, 0, 0, 0]
    const fence = [248, 0, 0, 0, ...s32(0x80000001), 3, 1, 2, 3]
    const desktopSize = [251, 0, 7, 128, 4, 56, 1, 0, ...s32(0), 0, 0, 0, 0, 7, 128, 4, 56, ...s32(0)]
    const xvp = [250, 0, 1, 2]
    const qemuKey = [255, 0, 0, 1, ...s32(0x61), ...s32(30)]
    const stream = [
      pixelFormat, setEncodings([7, 1]), update(0), key, pointer, cutText('hi'), fence, desktopSize, xvp, qemuKey,
    ]
    const expected = [pixelFormat, setEncodings([7, 1, -29, -250]), update(0), key, pointer, cutText('hi'),
      fence, desktopSize, xvp, qemuKey]

    const whole = opened()
    whole.push(...stream)
    expect(whole.out).toEqual(expected)

    const split = opened()
    for (const byte of stream.flat()) split.push([byte])
    expect(split.out).toEqual(expected)
    expect(split.closes).toEqual([])
  })

  it('an extended-clipboard ClientCutText with a negative length is passed whole', () => {
    const r = opened()
    // Notify, text format: the 4-byte flags are the whole payload, so the length is -4.
    const notify = [6, 0, 0, 0, ...s32(-4), 0x08, 0, 0, 0x01]
    r.push(notify, key)
    expect(r.out).toEqual([notify, key])
  })

  it('an unknown message type closes with reason closed', () => {
    const r = opened()
    r.push(update(1), update(1, 2), [7, 0, 0, 0])
    expect(r.closes).toEqual([['closed', 'unknown RFB client message type 7']])
    r.push(key)
    r.advance(200)
    expect(r.out).toEqual([update(1)])

    const continuous = opened()
    continuous.push([150, 1, 0, 0, 0, 0, 7, 128, 4, 56])
    expect(continuous.closes).toEqual([['closed', 'unknown RFB client message type 150']])

    const qemu = opened()
    qemu.push([255, 1, 0, 0])
    expect(qemu.closes).toEqual([['closed', 'unknown RFB client message type 255.1']])
  })

  it('a message longer than the largest one Xvnc takes closes with reason closed', () => {
    const r = opened()
    r.push([6, 0, 0, 0, ...s32(256 * 1024 + 1)])
    expect(r.closes).toEqual([['closed', 'RFB client message type 6 is 262153 bytes']])
    const negative = opened()
    negative.push([6, 0, 0, 0, ...s32(-(256 * 1024 + 1))])
    expect(negative.closes).toHaveLength(1)
    const atLimit = opened()
    atLimit.push(cutText('x'.repeat(256 * 1024)))
    expect(atLimit.closes).toEqual([])
    expect(atLimit.out).toHaveLength(1)
  })

  it('setProfile applies to the next SetEncodings and the next interval', () => {
    const r = opened()
    r.shaper.setProfile(direct)
    expect(r.out).toEqual([])
    r.push(setEncodings([7, -23]))
    expect(r.out).toEqual([setEncodings([7, -32 + 6, -256 + 2])])
    r.push(update(1, 1), update(1, 2))
    r.advance(66)
    expect(r.out).toHaveLength(2)
    r.advance(1)
    expect(r.out[2]).toEqual(update(1, 2))
  })

  it('setProfile sends the last SetEncodings again with the new levels', () => {
    // The route is known only after the viewer has sent its SetEncodings, and noVNC sends it again only when its
    // own settings change: without this, a stream that turns out direct would keep the relay levels.
    const r = opened()
    r.push(setEncodings([7, 1, -23]))
    r.shaper.setProfile(direct)
    expect(r.out).toEqual([setEncodings([7, 1, -29, -250]), setEncodings([7, 1, -26, -254])])
  })

  it('uses the real clock and timers by default', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'performance'] })
    const out: number[][] = []
    const shaper = new RfbShaper(relay)
    shaper.onOutput((bytes) => { out.push([...bytes]) })
    shaper.push(Uint8Array.from([...handshake, ...update(1, 1), ...update(1, 2)]))
    expect(out).toHaveLength(2)
    vi.advanceTimersByTime(200)
    expect(out[2]).toEqual(update(1, 2))
  })

  it('needs no listeners', () => {
    const shaper = new RfbShaper(relay, () => 0, () => {})
    expect(() => { shaper.push(Uint8Array.from([...handshake, 7])) }).not.toThrow()
  })

  describe('the text message', () => {
    /** A stream whose person pressed in the page at (500, 400), so a text is handed on. */
    function pressed(profile = relay) {
      const r = opened(profile)
      r.push(press(500, 400), lift(500, 400))
      r.out.length = 0
      return r
    }
    const asked = (r: ReturnType<typeof rig>) => r.texts.map(text => text.text)

    it('is taken out, handed on once with where the person pressed, and what follows waits for typed, then passes in order', async () => {
      const r = pressed()
      r.push(textMessage('你好'), key, pointer)
      r.push(update(1, 1))
      expect(r.texts.map(({ text, at }) => [text, at])).toEqual([['你好', { x: 500, y: 400, tabbed: false }]])
      expect(r.out).toEqual([])
      r.texts[0]!.answer('typed')
      await settled()
      expect(r.out).toEqual([key, pointer, update(1, 1)])
      // The wait is over: the next message passes at once.
      r.push(pointer)
      expect(r.out).toHaveLength(4)
      expect(r.texts).toHaveLength(1)
    })

    it('refused: the text goes as KeyEvents, then the held messages', async () => {
      const r = pressed()
      r.push(textMessage('é 中'), key)
      r.texts[0]!.answer('refused')
      await settled()
      expect(r.out).toEqual([...keysOf([0xe9, 0x20, 0x01004e2d]), key])
    })

    // Xvnc has the table's letters on keycodes it never reuses (keymap.mjs), so they arrive whole as keys wherever the
    // focus is: Chrome's find box and address bar included, where an insert cannot go.
    describe('ASCII and the keymap\'s letters', () => {
      it('go as keys at once, in order, wherever the focus is, never asked', () => {
        for (const r of [pressed(), opened()]) {
          r.push(textMessage('Chào bạn, Đức!'), key)
          expect(r.texts).toEqual([])
          expect(r.out).toEqual([...keysOf([...'Chào bạn, Đức!'].map(char => char.codePointAt(0)! > 0xff ? 0x01000000 + char.codePointAt(0)! : char.codePointAt(0)!)), key])
        }
      })

      it('every letter of the table goes as its own keysym: Latin-1 as itself, others 0x01000000 above', () => {
        const r = pressed()
        r.push(textMessage(LETTERS.flat().join('')))
        expect(r.texts).toEqual([])
        expect(r.out).toEqual(keysOf(LETTERS.flat().map(letter => letter.codePointAt(0)! > 0xff ? 0x01000000 + letter.codePointAt(0)! : letter.codePointAt(0)!)))
        expect(r.out.slice(0, 2)).toEqual(keysOf([0xe0]))
      })

      // Some input methods commit a letter and its marks apart.
      it('are read in NFC: a letter with its marks apart is the table\'s letter', () => {
        const r = pressed()
        r.push(textMessage('a\u0300 ư\u0323 e\u0302\u0301'))
        expect(r.texts).toEqual([])
        expect(r.out).toEqual(keysOf([0xe0, 0x20, 0x01001ef1, 0x20, 0x01001ebf]))
      })

      // NFC only decides the way: an insert takes the text as the viewer committed it, keys are the table's letters.
      it('a mark with no letter, or any other letter, sends the whole text the text\'s way, as committed', async () => {
        for (const text of ['\u0301', '中', '😀', 'œ', 'ß', 'Привет', 'chào 你']) {
          const r = pressed()
          r.push(textMessage(text))
          expect(asked(r), text).toEqual([text])
        }
        const r = pressed()
        r.push(textMessage('你e\u0301'), key)
        expect(asked(r)).toEqual(['你e\u0301'])
        // Refused, it goes as keys in NFC.
        r.texts[0]!.answer('refused')
        await settled()
        expect(r.out).toEqual([...keysOf([0x01004f60, 0xe9]), key])
        // With no press, as keys at once, in NFC.
        const unpressed = opened()
        unpressed.push(textMessage('你e\u0301'))
        expect(unpressed.out).toEqual(keysOf([0x01004f60, 0xe9]))
      })

      it('wait their turn behind a text still asked for', async () => {
        const r = pressed()
        r.push(textMessage('你'), textMessage('ạ'), key)
        expect(asked(r)).toEqual(['你'])
        expect(r.out).toEqual([])
        r.texts[0]!.answer('typed')
        await settled()
        expect(r.out).toEqual([...keysOf([0x01001ea1]), key])
      })
    })

    // The viewer sends Enter, Tab and BackSpace as keys around a text, never inside one; a byte order mark is text.
    it('a text holding a control character closes the stream; a byte order mark is kept', () => {
      for (const control of [0x00, 0x09, 0x0a, 0x1f, 0x7f]) {
        const r = pressed()
        r.push(textMessage([0x61, control, 0x62]), key)
        expect(r.closes).toEqual([['closed', 'RFB text message holds a control character']])
        expect(r.texts).toEqual([])
        expect(r.out).toEqual([])
      }
      const bom = pressed()
      bom.push(textMessage('\ufeffchào'))
      expect(asked(bom)).toEqual(['\ufeffchào'])
    })

    // Once asked, only the service's refusal sends the keys: any other end may come with the text inserted, so the
    // keys would type it twice. The held messages pass; the text is not typed again.
    it('an answer that is not known, or a failed one, sends no keys; a throw before asking sends them', async () => {
      const unknown = pressed()
      unknown.push(textMessage('你'), pointer)
      unknown.texts[0]!.answer('unknown')
      await settled()
      expect(unknown.out).toEqual([pointer])

      const failed = pressed()
      failed.push(textMessage('你'), pointer)
      failed.texts[0]!.fail(new Error('gone'))
      await settled()
      expect(failed.out).toEqual([pointer])

      const thrown = pressed()
      thrown.shaper.onText(() => { throw new Error('no tool server') })
      thrown.push(textMessage('你'), pointer)
      await settled()
      expect(thrown.out).toEqual([...keysOf([0x01004f60]), pointer])
    })

    // The tool server may insert the text after its answer is too late to wait for: the keys would type it twice.
    it('2000 ms without an answer gives the text up, and what waits goes only with the service\'s answer, with no keys for the text', async () => {
      const r = pressed()
      r.push(textMessage('你'), key)
      r.advance(1999)
      expect(r.texts[0]!.given.aborted).toBe(false)
      r.advance(1)
      expect(r.texts[0]!.given.aborted).toBe(true)
      r.advance(10_000)
      expect(r.out).toEqual([])
      r.texts[0]!.answer('unknown')
      r.texts[0]!.answer('refused')
      await settled()
      expect(r.out).toEqual([key])

      // Typed, then the old timer: nothing more.
      const typed = pressed()
      typed.push(textMessage('你'), key)
      typed.texts[0]!.answer('typed')
      await settled()
      typed.advance(2000)
      expect(typed.out).toEqual([key])
    })

    // The tool server may read the text after the wait, behind the keys typed meanwhile (an Enter): it is told to drop
    // it, and they go once it answered that it will (toolServers.ts).
    it('a wait that ends with no answer, past its time or past what it may hold, gives the text up; an answer does not', async () => {
      const late = pressed()
      late.push(textMessage('你'), ...keysOf([0xff0d]))
      late.advance(1999)
      expect(late.texts[0]!.given.aborted).toBe(false)
      late.advance(1)
      expect(late.texts[0]!.given.aborted).toBe(true)
      expect(late.out).toEqual([])
      late.texts[0]!.answer('unknown')
      await settled()
      expect(late.out).toEqual(keysOf([0xff0d]))

      const full = pressed()
      full.push(textMessage('你'), ...Array.from({ length: 257 }, () => pointer))
      expect(full.texts[0]!.given.aborted).toBe(true)
      expect(full.out).toEqual([])
      full.texts[0]!.answer('unknown')
      await settled()
      expect(full.out).toEqual(Array.from({ length: 257 }, () => pointer))

      for (const outcome of ['typed', 'refused', 'unknown'] as const) {
        const answered = pressed()
        answered.push(textMessage('你'))
        answered.texts[0]!.answer(outcome)
        await settled()
        answered.advance(2000)
        expect(answered.texts[0]!.given.aborted, outcome).toBe(false)
      }
    })

    // The service's own wait (toolServers.ts) ends first, so its word, a refusal at its very edge included, is the one
    // that counts: the keys go, rather than the text being lost.
    it('waits 500 ms past the service\'s own wait: a refusal at its edge still sends the keys', async () => {
      const r = pressed()
      r.push(textMessage('你'), key)
      r.advance(TEXT_MS)
      r.texts[0]!.answer('refused')
      await settled()
      expect(r.out).toEqual([...keysOf([0x01004f60]), key])
    })

    it('is asked at once, right after keys and clicks', () => {
      const r = pressed()
      r.push(keyEvent(1, 0xff08), keyEvent(0, 0xff08), textMessage('你'))
      expect(asked(r)).toEqual(['你'])
    })

    it('a second text waits its turn behind the first, is asked once the first is answered, and has a whole wait of its own', async () => {
      const r = pressed()
      r.push(textMessage('你'), key, textMessage('好'), pointer)
      expect(asked(r)).toEqual(['你'])
      r.advance(1000)
      r.texts[0]!.answer('typed')
      await settled()
      expect(r.out).toEqual([key])
      expect(asked(r)).toEqual(['你', '好'])
      r.advance(1999)
      expect(r.texts[1]!.given.aborted).toBe(false)
      r.advance(1)
      expect(r.texts[1]!.given.aborted).toBe(true)
      expect(r.out).toEqual([key])
      r.texts[1]!.answer('unknown')
      await settled()
      expect(r.out).toEqual([key, pointer])
    })

    it('held messages are shaped as they are released', async () => {
      const r = pressed()
      r.push(textMessage('你'), setEncodings([7, -23]), update(1, 1), update(1, 2))
      r.texts[0]!.answer('typed')
      await settled()
      expect(r.out).toEqual([setEncodings([7, -29, -250]), update(1, 1)])
      r.advance(200)
      expect(r.out[2]).toEqual(update(1, 2))
    })

    // Past the bound the text is given up, and what is held goes once the service answers; one more message before
    // that answer closes the stream, as nothing may go before it.
    it('holds at most 256 messages: the 257th gives the text up, with no keys for it; one more before the answer closes', async () => {
      const r = pressed()
      r.push(textMessage('你'), ...Array.from({ length: 256 }, () => pointer))
      expect(r.texts[0]!.given.aborted).toBe(false)
      r.push(key)
      expect(r.texts[0]!.given.aborted).toBe(true)
      expect(r.out).toEqual([])
      r.texts[0]!.answer('unknown')
      await settled()
      expect(r.out).toEqual([...Array.from({ length: 256 }, () => pointer), key])

      const more = pressed()
      more.push(textMessage('你'), ...Array.from({ length: 257 }, () => pointer))
      expect(more.closes).toEqual([])
      more.push(key)
      expect(more.closes).toEqual([['closed', 'RFB input held past its bound while a text is given up']])
      more.texts[0]!.answer('unknown')
      await settled()
      expect(more.out).toEqual([])
    })

    it('holds at most 64 KiB: a message past it gives the text up, with no keys for it; one more before the answer closes', async () => {
      const r = pressed()
      const fills = cutText('x'.repeat(64 * 1024 - 8 - 6))
      r.push(textMessage('你'), fills, pointer)
      expect(r.texts[0]!.given.aborted).toBe(false)
      r.push(pointer)
      expect(r.texts[0]!.given.aborted).toBe(true)
      expect(r.out).toEqual([])
      r.texts[0]!.answer('unknown')
      await settled()
      expect(r.out).toEqual([fills, pointer, pointer])

      const more = pressed()
      more.push(textMessage('你'), fills, pointer, pointer)
      more.push(pointer)
      expect(more.closes).toEqual([['closed', 'RFB input held past its bound while a text is given up']])
    })

    it('a length of 0 or past 4096, or bytes that are not UTF-8, close the stream, naming neither text nor length', () => {
      const atLimit = pressed()
      atLimit.push(textMessage(`${'你'.repeat(1365)}a`))
      expect(atLimit.texts).toHaveLength(1)
      expect(atLimit.closes).toEqual([])

      const empty = pressed()
      empty.push(textMessage(''))
      expect(empty.closes).toEqual([['closed', 'RFB text message out of bounds']])

      const long = pressed()
      // Past 4096 closes at the header, without waiting for the bytes.
      long.push([200, 0, 0x10, 0x01])
      expect(long.closes).toEqual([['closed', 'RFB text message out of bounds']])

      const broken = pressed()
      broken.push(textMessage([0x61, 0xff, 0x62]), key)
      expect(broken.closes).toEqual([['closed', 'RFB text message is not UTF-8']])
      expect(broken.out).toEqual([])
      expect(broken.texts).toEqual([])
    })

    it('a text split across pushes, byte by byte, is read whole', () => {
      const r = pressed()
      for (const byte of [...textMessage('你好 世界'), ...key]) r.push([byte])
      expect(asked(r)).toEqual(['你好 世界'])
      expect(r.closes).toEqual([])
      expect(r.out).toEqual([])
    })

    // Every key and pointer message passes here: none is copied but what a text holds back past this push.
    it('passes a message on as a view of the viewer\'s bytes; only one held behind a text is copied', async () => {
      const shaper = new RfbShaper(relay, () => 0, () => {})
      const out: Uint8Array[] = []
      shaper.onOutput((bytes) => { out.push(bytes) })
      let answer!: (outcome: TextOutcome) => void
      shaper.onText(() => new Promise((done) => { answer = done }))
      shaper.push(Uint8Array.from(handshake))
      const chunk = Uint8Array.from([...press(500, 400), ...key])
      shaper.push(chunk)
      expect(out.slice(1).map(bytes => bytes.buffer === chunk.buffer)).toEqual([true, true])
      const held = Uint8Array.from([...textMessage('你'), ...key])
      shaper.push(held)
      held.fill(0)
      answer('typed')
      await settled()
      expect(out.slice(3).map(bytes => [...bytes])).toEqual([key])
    })

    it('with no one to hand it to, the text goes as keys', async () => {
      const out: number[][] = []
      const shaper = new RfbShaper(relay, () => 0, () => {})
      shaper.onOutput((bytes) => { out.push([...bytes]) })
      shaper.push(Uint8Array.from([...handshake, ...press(5, 5), ...textMessage('你'), ...key]))
      await settled()
      expect(out.slice(2)).toEqual([...keysOf([0x01004f60]), key])
    })

    /**
     * Where the person's typing goes, read from their own presses and keys: Playwright's focus emulation tells Chrome
     * every tab it attached to is focused and seen, so the page's own word says nothing (crPage.js,
     * EmulationHandler::SetFocusEmulationEnabled).
     */
    describe('where the person types', () => {
      it('with no press since the stream opened, the text goes as keys at once, never asked', () => {
        const r = opened()
        r.push(textMessage('你'), key)
        expect(r.texts).toEqual([])
        expect(r.out).toEqual([...keysOf([0x01004f60]), key])
      })

      it('a chat box: two messages with Enter between them are both asked for', async () => {
        const r = pressed()
        r.push(textMessage('你好'))
        r.texts[0]!.answer('typed')
        await settled()
        r.push(...keysOf([0xff0d]), textMessage('世界'))
        expect(r.texts.map(({ text, at }) => [text, at])).toEqual([
          ['你好', { x: 500, y: 400, tabbed: false }], ['世界', { x: 500, y: 400, tabbed: false }],
        ])
      })

      // The tool server then inserts only into a field: a Tab past the last one leaves the page to Chrome's bar.
      it('a form: Tab and Shift+Tab between fields keep it, and say a Tab came; a press clears that', async () => {
        const r = pressed()
        r.push(textMessage('你'))
        r.texts[0]!.answer('typed')
        await settled()
        r.push(...keysOf([0xff09]), textMessage('好'))
        r.texts[1]!.answer('typed')
        await settled()
        r.push(keyEvent(1, 0xffe1), ...keysOf([0xfe20]), keyEvent(0, 0xffe1), textMessage('吗'))
        expect(r.texts.map(({ at }) => at.tabbed)).toEqual([false, true, true])
        r.texts[2]!.answer('typed')
        await settled()
        r.push(press(30, 600), lift(30, 600), textMessage('们'))
        expect(r.texts[3]!.at).toEqual({ x: 30, y: 600, tabbed: false, previous: { x: 500, y: 400 } })
      })

      // A menu or bubble opened from Chrome's bars (Find... in its menu) may hang over the page: the tool server
      // refuses a press right after a press in the bars, which only it can place.
      it('says where the press before the last one was, keys between them or not; the first press has none', () => {
        const r = opened()
        r.push(press(900, 60), lift(900, 60), press(500, 400), lift(500, 400), textMessage('你'))
        expect(r.texts[0]!.at).toEqual({ x: 500, y: 400, tabbed: false, previous: { x: 900, y: 60 } })

        const keyed = opened()
        keyed.push(press(900, 60), lift(900, 60), keyEvent(1, 0xffe3), ...keysOf([0x6c]), keyEvent(0, 0xffe3))
        keyed.push(...keysOf([0x61]), press(500, 400), lift(500, 400), textMessage('你'))
        expect(keyed.texts[0]!.at).toEqual({ x: 500, y: 400, tabbed: false, previous: { x: 900, y: 60 } })

        const first = opened()
        first.push(press(500, 400), lift(500, 400), textMessage('你'))
        expect(first.texts[0]!.at).toEqual({ x: 500, y: 400, tabbed: false })
      })

      // Enter and Escape end what a press in the bars opened: the address bar, a menu, a bubble.
      it('Enter or Escape after a press forgets it: a press in the page after typing an address has none before it', () => {
        for (const ends of [0xff0d, 0xff8d, 0xff1b]) {
          const r = opened()
          r.push(press(300, 60), lift(300, 60), ...keysOf([0x61, 0x62, 0x63, ends]), press(500, 400), lift(500, 400), textMessage('你'))
          expect(r.texts[0]!.at, ends.toString(16)).toEqual({ x: 500, y: 400, tabbed: false })
        }
      })

      it('a key that takes the focus out of the page sends the next text as keys, until the next press', () => {
        const ctrl = 0xffe3
        const shift = 0xffe1
        const alt = 0xffe9
        const chords: number[][][] = [
          [keyEvent(1, ctrl), ...keysOf([0x6c]), keyEvent(0, ctrl)], // Ctrl+L
          [keyEvent(1, ctrl), ...keysOf([0x66]), keyEvent(0, ctrl)], // Ctrl+F
          [keyEvent(1, alt), ...keysOf([0x64]), keyEvent(0, alt)], // Alt+D
          [keyEvent(1, ctrl), keyEvent(1, shift), ...keysOf([0x4e]), keyEvent(0, shift), keyEvent(0, ctrl)], // Ctrl+Shift+N
          [keyEvent(1, ctrl), keyEvent(1, shift), ...keysOf([0x49]), keyEvent(0, shift), keyEvent(0, ctrl)], // Ctrl+Shift+I
          [keyEvent(1, ctrl), ...keysOf([0xff09]), keyEvent(0, ctrl)], // Ctrl+Tab
          keysOf([0xffc3]), // F6
          [[255, 0, 0, 1, ...s32(0xffc9), ...s32(88)], [255, 0, 0, 0, ...s32(0xffc9), ...s32(88)]], // F12, as a QEMU key
          // The rest of Linux Chrome's keys that open a tab, a window, a dialog or a menu, or focus its bars
          // (chrome/browser/ui/accelerator_table.cc).
          [keyEvent(1, ctrl), ...keysOf([0x75]), keyEvent(0, ctrl)], // Ctrl+U, the source in a new tab
          [keyEvent(1, ctrl), ...keysOf([0xffc1]), keyEvent(0, ctrl)], // Ctrl+F4
          [keyEvent(1, alt), ...keysOf([0xffc1]), keyEvent(0, alt)], // Alt+F4
          [keyEvent(1, ctrl), ...keysOf([0xffb1]), keyEvent(0, ctrl)], // Ctrl+1 on the keypad
          keysOf([0xffc4]), // F7, caret browsing's dialog
          keysOf([0xff61]), // Print
          keysOf([0x1008ff1b]), // the keyboard's Search key
          [keyEvent(1, alt), keyEvent(0, alt)], // Alt alone, the menu
          [keyEvent(1, alt), keyEvent(1, alt), keyEvent(1, alt), keyEvent(0, alt)], // Alt held: its repeats are still Alt alone
          ...[0x44, 0x50, 0x4d].map(letter => [keyEvent(1, ctrl), keyEvent(1, shift), ...keysOf([letter]), keyEvent(0, shift), keyEvent(0, ctrl)]), // Ctrl+Shift+D, P, M
          ...[0x41, 0x42, 0x44, 0x49, 0x4e, 0x52].map(letter => [keyEvent(1, alt), keyEvent(1, shift), ...keysOf([letter]), keyEvent(0, shift), keyEvent(0, alt)]), // Alt+Shift+A, B, D, I, N, R
          // Tab groups: Alt+Shift+C, P, X, Z, W add a tab, make a group, move between groups, close one.
          ...[0x43, 0x50, 0x58, 0x5a, 0x57].map(letter => [keyEvent(1, alt), keyEvent(1, shift), ...keysOf([letter]), keyEvent(0, shift), keyEvent(0, alt)]),
          // A key of another script or Latin-1 that Chrome reads by its place: on a Russian layout Ctrl+д is Ctrl+L.
          [keyEvent(1, ctrl), ...keysOf([0x6c4]), keyEvent(0, ctrl)], // Ctrl+д
          [keyEvent(1, alt), ...keysOf([0x6d7]), keyEvent(0, alt)], // Alt+в
          [keyEvent(1, ctrl), ...keysOf([0xe9]), keyEvent(0, ctrl)], // Ctrl+é
          [keyEvent(1, ctrl), keyEvent(1, shift), ...keysOf([0x7e1]), keyEvent(0, shift), keyEvent(0, ctrl)], // Ctrl+Shift+α
        ]
        for (const chord of chords) {
          const r = pressed()
          r.push(...chord, textMessage('你'))
          expect(r.texts, JSON.stringify(chord)).toEqual([])
          expect(r.out.slice(-2)).toEqual(keysOf([0x01004f60]))
          r.push(press(500, 400), lift(500, 400), textMessage('你'))
          expect(asked(r)).toEqual(['你'])
        }
      })

      it('keys and chords that stay in the page keep it', () => {
        const ctrl = 0xffe3
        const r = pressed()
        for (const letter of 'acvxzybi') r.push(keyEvent(1, ctrl), ...keysOf([letter.charCodeAt(0)]), keyEvent(0, ctrl))
        // Alt held through a key is no tap of Alt alone.
        r.push(keyEvent(1, 0xffe9), ...keysOf([0xff51]), keyEvent(0, 0xffe9))
        // Shift, BackSpace, Delete, the arrows, Home, End, Page Up and Down, Escape and plain letters.
        r.push(...keysOf([0xffe1, 0xff08, 0xffff, 0xff51, 0xff52, 0xff53, 0xff54, 0xff50, 0xff57, 0xff55, 0xff56, 0xff1b, 0x61]))
        // Ctrl with an edit key or ASCII sign: Chrome reads those by their keysym, and none leaves the page.
        for (const sym of [0xff08, 0xff51, 0xff53, 0xff0d, 0x2d, 0x3d, 0x2f]) r.push(keyEvent(1, ctrl), ...keysOf([sym]), keyEvent(0, ctrl))
        // Another script typed plainly, or with Shift.
        r.push(...keysOf([0x6c4]), keyEvent(1, 0xffe1), ...keysOf([0x6e4]), keyEvent(0, 0xffe1))
        // XF86Close and XF86New: Chrome on X11 maps them to no key (keyboard_code_conversion_x.cc), so its own Close and
        // New keys (VKEY_CLOSE, VKEY_NEW) never come from them.
        r.push(...keysOf([0x1008ff56, 0x1008ff68]))
        r.push(textMessage('你'))
        expect(r.texts.map(({ at }) => at)).toEqual([{ x: 500, y: 400, tabbed: false }])
      })

      // Chrome's find box stands over the page: the tool server tells a press in it from one in the page (#6424).
      // Right after a find key the focus is in the box, and Escape closes it; after a press, Escape may be the page's,
      // which does not close it. It stays with its tab, so a key to another tab clears it.
      it('a find key says the find box is open with each press after it, until Escape before any press or a key to another tab', () => {
        const ctrl = 0xffe3
        const shift = 0xffe1
        const finds: number[][][] = [
          [keyEvent(1, ctrl), ...keysOf([0x66]), keyEvent(0, ctrl)], // Ctrl+F
          keysOf([0xffc0]), // F3
          [keyEvent(1, shift), ...keysOf([0xffc0]), keyEvent(0, shift)], // Shift+F3
          [keyEvent(1, ctrl), ...keysOf([0x67]), keyEvent(0, ctrl)], // Ctrl+G
          [keyEvent(1, ctrl), keyEvent(1, shift), ...keysOf([0x47]), keyEvent(0, shift), keyEvent(0, ctrl)], // Ctrl+Shift+G
        ]
        for (const find of finds) {
          const r = pressed()
          r.push(...find, press(800, 100), lift(800, 100), textMessage('你'))
          r.texts[0]!.answer('refused')
          expect(r.texts.map(({ at }) => at), JSON.stringify(find)).toEqual([{ x: 800, y: 100, tabbed: false, findOpen: true, previous: { x: 500, y: 400 } }])
        }
        for (const find of finds) {
          const escaped = pressed()
          escaped.push(...find, ...keysOf([0xff1b]), press(800, 100), lift(800, 100), textMessage('你'))
          expect(escaped.texts.map(({ at }) => at.findOpen), JSON.stringify(find)).toEqual([undefined])
        }
        // Escape after a press, in the page or in the box, leaves it open.
        const pressedFirst = pressed()
        pressedFirst.push(...finds[0]!, press(800, 100), lift(800, 100), ...keysOf([0xff1b]), press(800, 100), lift(800, 100), textMessage('你'))
        expect(pressedFirst.texts.map(({ at }) => at.findOpen)).toEqual([true])
        // A key that takes the focus out of the box, Tab or a lone Alt let go, is as a press: Escape is then not the box's.
        for (const away of [
          [keyEvent(1, ctrl), ...keysOf([0x6c]), keyEvent(0, ctrl)], // Ctrl+L
          keysOf([0xffc3]), // F6
          keysOf([0xff09]), // Tab
          [keyEvent(1, shift), ...keysOf([0xfe20]), keyEvent(0, shift)], // Shift+Tab
          [keyEvent(1, 0xffe9), keyEvent(0, 0xffe9)], // Alt alone, the menu
        ]) {
          const left = pressed()
          left.push(...finds[0]!, ...away, ...keysOf([0xff1b]), press(800, 100), lift(800, 100), textMessage('你'))
          expect(left.texts.map(({ at }) => at.findOpen), JSON.stringify(away)).toEqual([true])
        }
        // Escape closed it; a find key opens it again.
        const again = pressed()
        again.push(...finds[0]!, ...keysOf([0xff1b]), ...finds[1]!, press(800, 100), lift(800, 100), textMessage('你'))
        expect(again.texts.map(({ at }) => at.findOpen)).toEqual([true])

        const switches: number[][][] = [
          [keyEvent(1, ctrl), ...keysOf([0xff09]), keyEvent(0, ctrl)], // Ctrl+Tab
          [keyEvent(1, ctrl), keyEvent(1, shift), ...keysOf([0xfe20]), keyEvent(0, shift), keyEvent(0, ctrl)], // Ctrl+Shift+Tab
          [keyEvent(1, ctrl), ...keysOf([0xff55]), keyEvent(0, ctrl)], // Ctrl+Page Up
          [keyEvent(1, ctrl), ...keysOf([0xff56]), keyEvent(0, ctrl)], // Ctrl+Page Down
          ...[0x31, 0x35, 0x39].map(digit => [keyEvent(1, ctrl), ...keysOf([digit]), keyEvent(0, ctrl)]), // Ctrl+1, 5, 9
        ]
        for (const away of switches) {
          const r = pressed()
          r.push(...finds[0]!, ...away, press(800, 100), lift(800, 100), textMessage('你'))
          expect(r.texts.map(({ at }) => at.findOpen), JSON.stringify(away)).toEqual([undefined])
        }
      })

      it('the wheel is no press, nor is a move with a button held', () => {
        const wheel = opened()
        wheel.push([5, 8, 1, 244, 1, 144], [5, 0, 1, 244, 1, 144], textMessage('你'))
        expect(wheel.texts).toEqual([])

        const drag = opened()
        drag.push(press(10, 10), [5, 1, 1, 244, 1, 144], textMessage('你'))
        expect(drag.texts.map(({ at }) => at)).toEqual([{ x: 10, y: 10, tabbed: false }])
      })
    })

    // The stream ended: nothing it held is sent, and nothing more is asked.
    it('dispose drops a waiting text and what it holds; an answer after it sends nothing', async () => {
      const r = pressed()
      r.push(textMessage('你'), key, textMessage('好'))
      r.shaper.dispose()
      // The service is told to drop it, as for a wait that ends.
      expect(r.texts[0]!.given.aborted).toBe(true)
      r.texts[0]!.answer('refused')
      await settled()
      r.advance(2000)
      r.push(key, textMessage('吗'))
      expect(r.out).toEqual([])
      expect(asked(r)).toEqual(['你'])
      expect(r.closes).toEqual([])
    })

    it('says nothing of the text in any log line', async () => {
      const said = [
        vi.spyOn(console, 'log'), vi.spyOn(console, 'info'), vi.spyOn(console, 'warn'), vi.spyOn(console, 'error'),
        vi.spyOn(console, 'debug'), vi.spyOn(process.stderr, 'write'),
      ]
      const r = pressed()
      r.push(textMessage('秘密'))
      r.texts[0]!.answer('refused')
      await settled()
      r.push(textMessage('秘密'))
      r.texts[1]!.fail(new Error('秘密'))
      await settled()
      r.push(textMessage('秘密'))
      r.advance(2000)
      r.push(textMessage([0xff]))
      for (const spy of said) expect(spy).not.toHaveBeenCalled()
      // No number at all, beyond the encoding's name.
      expect(r.closes.flat().join(' ').replace('UTF-8', '')).not.toMatch(/秘|密|\d/)
    })
  })
})
