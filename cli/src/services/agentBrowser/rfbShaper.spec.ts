import { afterEach, describe, expect, it, vi } from 'vitest'
import { RfbShaper, type TextOutcome } from './rfbShaper.js'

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
  const texts: { text: string; answer: (outcome: TextOutcome) => void; fail: (error: Error) => void }[] = []
  shaper.onText(text => new Promise((answer, fail) => { texts.push({ text, answer, fail }) }))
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
    it('is taken out, handed on once, and what follows waits for typed, then passes in order', async () => {
      const r = opened()
      r.push(textMessage('chào'), key, pointer)
      r.push(update(1, 1))
      expect(r.texts.map(asked => asked.text)).toEqual(['chào'])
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
      const r = opened()
      r.push(textMessage('é ữ'), key)
      r.texts[0]!.answer('refused')
      await settled()
      expect(r.out).toEqual([...keysOf([0xe9, 0x20, 0x01001eef]), key])
    })

    // The viewer sends Enter, Tab and BackSpace as keys around a text, never inside one; a byte order mark is text.
    it('a text holding a control character closes the stream; a byte order mark is kept', () => {
      for (const control of [0x00, 0x09, 0x0a, 0x1f, 0x7f]) {
        const r = opened()
        r.push(textMessage([0x61, control, 0x62]), key)
        expect(r.closes).toEqual([['closed', 'RFB text message holds a control character']])
        expect(r.texts).toEqual([])
        expect(r.out).toEqual([])
      }
      const bom = opened()
      bom.push(textMessage('\ufeffchào'))
      expect(bom.texts.map(asked => asked.text)).toEqual(['\ufeffchào'])
    })

    // Once asked, only the service's refusal sends the keys: any other end may come with the text inserted, so the
    // keys would type it twice. The held messages pass; the text is not typed again.
    it('an answer that is not known, or a failed one, sends no keys; a throw before asking sends them', async () => {
      const unknown = opened()
      unknown.push(textMessage('ạ'), pointer)
      unknown.texts[0]!.answer('unknown')
      await settled()
      expect(unknown.out).toEqual([pointer])

      const failed = opened()
      failed.push(textMessage('ạ'), pointer)
      failed.texts[0]!.fail(new Error('gone'))
      await settled()
      expect(failed.out).toEqual([pointer])

      const thrown = opened()
      thrown.shaper.onText(() => { throw new Error('no tool server') })
      thrown.push(textMessage('ạ'), pointer)
      await settled()
      expect(thrown.out).toEqual([...keysOf([0x01001ea1]), pointer])
    })

    // The tool server may insert the text after its answer is too late to wait for: the keys would type it twice.
    it('1500 ms without an answer releases what waits, sends no keys, and an answer after that is ignored', async () => {
      const r = opened()
      r.push(textMessage('ạ'), key)
      r.advance(1499)
      expect(r.out).toEqual([])
      r.advance(1)
      expect(r.out).toEqual([key])
      r.texts[0]!.answer('typed')
      r.texts[0]!.answer('refused')
      await settled()
      expect(r.out).toEqual([key])

      // Typed, then the old timer: nothing more.
      const typed = opened()
      typed.push(textMessage('ạ'), key)
      typed.texts[0]!.answer('typed')
      await settled()
      typed.advance(1500)
      expect(typed.out).toEqual([key])
    })

    it('a second text waits its turn behind the first, and has its own wait', async () => {
      const r = opened()
      r.push(textMessage('ạ'), key, textMessage('ữ'), pointer)
      expect(r.texts.map(asked => asked.text)).toEqual(['ạ'])
      r.texts[0]!.answer('typed')
      await settled()
      expect(r.out).toEqual([key])
      // The key just released has 150 ms to reach Chrome first.
      expect(r.texts.map(asked => asked.text)).toEqual(['ạ'])
      r.advance(150)
      expect(r.texts.map(asked => asked.text)).toEqual(['ạ', 'ữ'])
      r.texts[1]!.answer('refused')
      await settled()
      expect(r.out).toEqual([key, ...keysOf([0x01001eef]), pointer])
    })

    // Each text's 1500 ms counts from its own arrival, so a run of texts behind a service that says nothing holds
    // the keys after them 1500 ms, not 1500 ms per text.
    it('a text whose 1500 ms ran out while it waited behind another goes as keys at once, never asked', () => {
      const r = opened()
      r.push(textMessage('ạ'), key)
      r.advance(1000)
      r.push(textMessage('ữ'), pointer)
      r.advance(500)
      expect(r.out).toEqual([key])
      expect(r.texts.map(asked => asked.text)).toEqual(['ạ'])
      // The second has 1000 ms of its own left: it is asked once the key is 150 ms old, and ends at its own 1500 ms.
      r.advance(150)
      expect(r.texts.map(asked => asked.text)).toEqual(['ạ', 'ữ'])
      r.advance(849)
      expect(r.out).toEqual([key])
      r.advance(1)
      expect(r.out).toEqual([key, pointer])

      const late = opened()
      late.push(textMessage('ạ'), key, textMessage('ữ'), pointer)
      late.advance(1500)
      expect(late.texts.map(asked => asked.text)).toEqual(['ạ'])
      expect(late.out).toEqual([key, ...keysOf([0x01001eef]), pointer])
    })

    it('held messages are shaped as they are released', async () => {
      const r = opened()
      r.push(textMessage('ạ'), setEncodings([7, -23]), update(1, 1), update(1, 2))
      r.texts[0]!.answer('typed')
      await settled()
      expect(r.out).toEqual([setEncodings([7, -29, -250]), update(1, 1)])
      r.advance(200)
      expect(r.out[2]).toEqual(update(1, 2))
    })

    it('holds at most 256 messages: the 257th ends the wait, with no keys for a text already asked for', async () => {
      const r = opened()
      r.push(textMessage('ạ'), ...Array.from({ length: 256 }, () => pointer))
      expect(r.out).toEqual([])
      r.push(key)
      expect(r.out).toEqual([...Array.from({ length: 256 }, () => pointer), key])
      r.texts[0]!.answer('refused')
      await settled()
      expect(r.out).toHaveLength(257)
    })

    it('holds at most 64 KiB: a message past it ends the wait, with no keys for a text already asked for', () => {
      const r = opened()
      const fills = cutText('x'.repeat(64 * 1024 - 8 - 6))
      r.push(textMessage('ạ'), fills, pointer)
      expect(r.out).toEqual([])
      r.push(pointer)
      expect(r.out).toEqual([fills, pointer, pointer])
    })

    it('a length of 0 or past 4096, or bytes that are not UTF-8, close the stream, naming neither text nor length', () => {
      const atLimit = opened()
      atLimit.push(textMessage(`${'ạ'.repeat(1365)}a`))
      expect(atLimit.texts).toHaveLength(1)
      expect(atLimit.closes).toEqual([])

      const empty = opened()
      empty.push(textMessage(''))
      expect(empty.closes).toEqual([['closed', 'RFB text message out of bounds']])

      const long = opened()
      // Past 4096 closes at the header, without waiting for the bytes.
      long.push([200, 0, 0x10, 0x01])
      expect(long.closes).toEqual([['closed', 'RFB text message out of bounds']])

      const broken = opened()
      broken.push(textMessage([0x61, 0xff, 0x62]), key)
      expect(broken.closes).toEqual([['closed', 'RFB text message is not UTF-8']])
      expect(broken.out).toEqual([])
      expect(broken.texts).toEqual([])
    })

    it('a text split across pushes, byte by byte, is read whole', () => {
      const r = opened()
      for (const byte of [...textMessage('chào bạn'), ...key]) r.push([byte])
      expect(r.texts.map(asked => asked.text)).toEqual(['chào bạn'])
      expect(r.closes).toEqual([])
      expect(r.out).toEqual([])
    })

    it('with no one to hand it to, the text goes as keys', async () => {
      const out: number[][] = []
      const shaper = new RfbShaper(relay, () => 0, () => {})
      shaper.onOutput((bytes) => { out.push([...bytes]) })
      shaper.push(Uint8Array.from([...handshake, ...textMessage('ạ'), ...key]))
      await settled()
      expect(out.slice(1)).toEqual([...keysOf([0x01001ea1]), key])
    })

    // Keys go Xvnc -> X -> Chrome and the text goes by CDP: a text asked for at once could overtake keys Chrome has
    // not read yet, the BackSpaces of a rewrite above all. So it is asked only once the last key is 150 ms old.
    it('is asked only once the keys and clicks sent before it have had 150 ms to reach Chrome', async () => {
      const r = opened()
      const backspace = keyEvent(1, 0xff08)
      r.push(backspace, keyEvent(0, 0xff08))
      r.advance(40)
      r.push(textMessage('ạ'), pointer)
      expect(r.out).toEqual([backspace, keyEvent(0, 0xff08)])
      expect(r.texts).toEqual([])
      r.advance(109)
      expect(r.texts).toEqual([])
      r.advance(1)
      expect(r.texts.map(asked => asked.text)).toEqual(['ạ'])
      r.texts[0]!.answer('typed')
      await settled()
      expect(r.out).toEqual([backspace, keyEvent(0, 0xff08), pointer])

      // A QEMU key and a pointer whose buttons changed are keys too; a pointer that only moves is not.
      const qemu = opened()
      qemu.push([255, 0, 0, 1, ...s32(0x61), ...s32(30)], textMessage('ạ'))
      expect(qemu.texts).toEqual([])
      qemu.advance(150)
      expect(qemu.texts).toHaveLength(1)
      const click = opened()
      click.push(pointer, [5, 0, 0, 10, 0, 20], textMessage('ạ'))
      expect(click.texts).toEqual([])
      click.advance(150)
      expect(click.texts).toHaveLength(1)
      const move = opened()
      move.push([5, 0, 0, 11, 0, 21], [5, 0, 0, 12, 0, 22], textMessage('ạ'))
      expect(move.texts).toHaveLength(1)

      // Keys long gone: at once.
      const later = opened()
      later.push(key)
      later.advance(150)
      later.push(textMessage('ạ'))
      expect(later.texts).toHaveLength(1)
    })

    it('a wait that ends while the keys settle sends the text as keys and never asks for it', () => {
      const r = opened()
      r.push(key, textMessage('ạ'), ...Array.from({ length: 257 }, () => pointer))
      expect(r.out).toEqual([key, ...keysOf([0x01001ea1]), ...Array.from({ length: 257 }, () => pointer)])
      r.advance(1500)
      expect(r.texts).toEqual([])
      expect(r.out).toHaveLength(1 + 2 + 257)
    })

    it('says nothing of the text in any log line', async () => {
      const said = [
        vi.spyOn(console, 'log'), vi.spyOn(console, 'info'), vi.spyOn(console, 'warn'), vi.spyOn(console, 'error'),
        vi.spyOn(console, 'debug'), vi.spyOn(process.stderr, 'write'),
      ]
      const r = opened()
      r.push(textMessage('bí mật'))
      r.texts[0]!.answer('refused')
      await settled()
      r.push(textMessage('bí mật'))
      r.advance(150)
      r.texts[1]!.fail(new Error('bí mật'))
      await settled()
      r.push(textMessage('bí mật'))
      r.advance(1500)
      r.push(textMessage([0xff]))
      for (const spy of said) expect(spy).not.toHaveBeenCalled()
      // No number at all, beyond the encoding's name.
      expect(r.closes.flat().join(' ').replace('UTF-8', '')).not.toMatch(/bí|mật|\d/)
    })
  })
})
