import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CableType, encodeCableFrame } from '../cableFrame.js'
import { DialVerdicts } from '../dialPortVerdicts.js'
import type { DialPort } from '../serial.js'
import { EYE_INTERFACE, EYE_PRODUCT_ID, EYE_VENDOR_ID } from '../serial.js'
import { FakeEye } from '../../testing/fakeEye.js'
import { createEyeLink, type EyeLink } from './eyeLink.js'
import type { EyeHostMessage, EyeMessage } from './eyeWire.js'

const ASK = '0123456789abcdef0123456789abcdef'
const LOOK: EyeHostMessage = { t: 'eye.look', ask: ASK, agent: 'Builder08', engine: 'Claude Code', lab: 'Anthropic', kind: 'look' }

function eyePort(path = '/dev/cu.usbmodem5A7B0103', serialNumber = '5a7b', session = '1'): DialPort {
  return { path, vendorId: EYE_VENDOR_ID, productId: EYE_PRODUCT_ID, serialNumber, session, iface: EYE_INTERFACE }
}

/** `onHeard` runs as each message is handed on, as a host that answers at once does. */
function fixture(onHeard: (message: EyeMessage, link: EyeLink) => void = () => {}, verdicts?: DialVerdicts) {
  const eye = new FakeEye()
  const logs: string[] = []
  const heard: EyeMessage[] = []
  const data: Array<{ kind: 'img' | 'pcm'; bytes: Uint8Array }> = []
  const up: Array<string | undefined> = []
  /** The paths the link asked to open, in order. */
  const opens: string[] = []
  /** The last open's onData, to put raw frames on the wire. */
  let wire: (chunk: Buffer) => void = () => {}
  const open = (port: DialPort, onData: (chunk: Buffer) => void, onClosed: (why: string) => void) => {
    opens.push(port.path)
    wire = onData
    return eye.open(port, onData, onClosed)
  }
  const link: EyeLink = createEyeLink({
    log: (line) => logs.push(line),
    heard: (message) => { heard.push(message); onHeard(message, link) },
    data: (kind, bytes) => data.push({ kind, bytes }),
    up: (id) => up.push(id),
    verdicts,
  })
  return { eye, link, logs, heard, data, up, opens, open, raw: (bytes: Uint8Array) => wire(Buffer.from(bytes)) }
}

/** Lets the open's promise and the fake's answers land. */
const settle = () => vi.advanceTimersByTimeAsync(0)
const welcomes = (eye: FakeEye) => eye.received.filter((m) => m.t === 'welcome').length

describe('eyeLink', () => {
  let links: EyeLink[] = []
  const make = (onHeard?: (message: EyeMessage, link: EyeLink) => void, verdicts?: DialVerdicts) => {
    const f = fixture(onHeard, verdicts)
    links.push(f.link)
    return f
  }

  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(async () => {
    for (const link of links) await link.stop()
    links = []
    vi.useRealTimers()
  })

  it("opens the Eye's port, welcomes an eye's hello, and sends eye.* only after", async () => {
    const { eye, link, up, open, heard } = make()
    link.seen([eyePort()], open)
    await settle()
    expect(eye.opened).toBe(1)

    expect(link.send(LOOK)).toBe(false)
    expect(eye.received).toEqual([])

    eye.hello()
    await settle()
    expect(eye.received[0]).toEqual({ t: 'welcome', proto: 1 })
    expect(up).toEqual(['eye:5A7B:2'])
    // The firmware's eye.state right after welcome reaches heard; hello and pong never do.
    expect(heard).toEqual([{ t: 'eye.state', lens: 'clear', aimed: true, on: true }])

    expect(link.send(LOOK)).toBe(true)
    expect(eye.received.slice(1)).toEqual([LOOK])
    expect(eye.lastAsk()).toBe(ASK)
  })

  it('an Eye that is off answers each eye.look with eye.fail off', async () => {
    const { eye, link, open, heard } = make()
    link.seen([eyePort()], open)
    await settle()
    eye.hello()
    await settle()
    eye.state({ lens: 'clear', aimed: true, on: false })
    await settle()
    heard.length = 0

    expect(link.send(LOOK)).toBe(true)
    await settle()
    expect(heard).toEqual([{ t: 'eye.fail', ask: ASK, why: 'off' }])

    eye.state({ lens: 'clear', aimed: true, on: true })
    await settle()
    heard.length = 0
    const second = 'fedcba9876543210fedcba9876543210'
    expect(link.send({ ...LOOK, ask: second })).toBe(true)
    await settle()
    expect(heard).toEqual([])
    expect(eye.lastAsk()).toBe(second)

    // Off mid-look stops the capture.
    eye.state({ lens: 'clear', aimed: true, on: false })
    await settle()
    expect(heard).toEqual([
      { t: 'eye.state', lens: 'clear', aimed: true, on: false },
      { t: 'eye.fail', ask: second, why: 'off' },
    ])
  })

  it('an eye.look while another runs gets eye.fail busy', async () => {
    const { eye, link, open, heard } = make()
    link.seen([eyePort()], open)
    await settle()
    eye.hello()
    await settle()
    heard.length = 0
    const second = 'fedcba9876543210fedcba9876543210'

    expect(link.send(LOOK)).toBe(true)
    expect(link.send({ ...LOOK, ask: second })).toBe(true)
    await settle()
    expect(heard).toEqual([{ t: 'eye.fail', ask: second, why: 'busy' }])

    // Once the first has its answer, the next look runs.
    eye.fail(ASK, 'dark')
    await settle()
    heard.length = 0
    expect(link.send({ ...LOOK, ask: second })).toBe(true)
    await settle()
    expect(heard).toEqual([])
  })

  it('a look after a cancelled one is answered, not busy', async () => {
    const { eye, link, open, heard } = make()
    link.seen([eyePort()], open)
    await settle()
    eye.hello()
    await settle()
    heard.length = 0
    const second = 'fedcba9876543210fedcba9876543210'

    expect(link.send(LOOK)).toBe(true)
    expect(link.send({ t: 'eye.close', ask: ASK, why: 'cancelled' })).toBe(true)
    await settle()
    // The firmware ends a closed ask with no answer.
    expect(heard).toEqual([])
    expect(link.send({ ...LOOK, ask: second })).toBe(true)
    await settle()
    expect(heard).toEqual([])
    expect(eye.lastAsk()).toBe(second)
  })

  it('a look sent right as the previous image, sound or fail ends is not busy', async () => {
    const asks = ['11111111111111111111111111111111', '22222222222222222222222222222222', '33333333333333333333333333333333']
    const { eye, link, open, heard } = make((message, l) => {
      // The host answers each end with the next look, from inside the fake's own send.
      const next = asks[asks.indexOf((message as { ask?: string }).ask ?? '') + 1]
      if ((message.t === 'eye.frame.end' || message.t === 'eye.sound.end' || message.t === 'eye.fail') && next) l.send({ ...LOOK, ask: next })
    })
    link.seen([eyePort()], open)
    await settle()
    eye.hello()
    await settle()
    heard.length = 0

    expect(link.send({ ...LOOK, ask: asks[0] })).toBe(true)
    eye.image(asks[0], Buffer.alloc(10, 1))
    eye.sound(asks[1], Buffer.alloc(10, 2))
    await settle()
    eye.fail(asks[2], 'dark')
    await settle()
    expect(heard.filter((m) => m.t === 'eye.fail')).toEqual([{ t: 'eye.fail', ask: asks[2], why: 'dark' }])
    expect(eye.lastAsk()).toBe(asks[2])
  })

  it('names an Eye with no serial number by its port', async () => {
    const { eye, link, up, open } = make()
    const { serialNumber: _, ...bare } = eyePort('/dev/ttyACM0')
    link.seen([bare], open)
    await settle()
    eye.hello()
    await settle()
    expect(up).toEqual(['eye:/dev/ttyACM0:2'])
  })

  it('a hello with the same boot changes nothing', async () => {
    const { eye, link, up, open } = make()
    link.seen([eyePort()], open)
    await settle()
    eye.hello()
    await settle()
    await vi.advanceTimersByTimeAsync(2_000)
    eye.hello()
    await settle()
    expect(link.send(LOOK)).toBe(true)
    await vi.advanceTimersByTimeAsync(15_000)
    eye.hello() // mid-ask
    await settle()
    expect(welcomes(eye)).toBe(1)
    expect(up).toEqual(['eye:5A7B:2'])
  })

  it('a hello with a new boot is a restart', async () => {
    const { eye, link, up, open, logs } = make()
    link.seen([eyePort()], open)
    await settle()
    eye.hello()
    await settle()
    eye.restart()
    eye.hello()
    await settle()
    expect(up).toEqual(['eye:5A7B:2', undefined, 'eye:5A7B:2'])
    expect(welcomes(eye)).toBe(2)
    expect(eye.opened).toBe(1)
    expect(logs).toContain('[eye] link · restarted')
  })

  it("another product's hello, or none in 20 s, is not an eye until replugged", async () => {
    const { eye, link, open, logs, opens, up } = make()
    link.seen([eyePort()], open)
    await settle()
    eye.hello('harness')
    await settle()
    expect(logs).toContain('[eye] link · not an eye')
    expect(welcomes(eye)).toBe(0)
    link.seen([eyePort()], open)
    await settle()
    expect(opens).toHaveLength(1)

    // Plugged again: a new attachment.
    link.seen([eyePort(undefined, undefined, '2')], open)
    await settle()
    expect(opens).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(20_000) // says nothing
    expect(logs.filter((l) => l === '[eye] link · not an eye')).toHaveLength(2)
    link.seen([eyePort(undefined, undefined, '2')], open)
    await settle()
    expect(opens).toHaveLength(2)
    expect(vi.getTimerCount()).toBe(0)

    // Another path is another port.
    link.seen([eyePort('/dev/cu.usbmodem9C9C0103', '9c9c', '2')], open)
    await settle()
    expect(opens).toHaveLength(3)
    eye.hello()
    await settle()
    expect(up).toEqual(['eye:9C9C:2'])
  })

  it('a board judged not an Eye is not opened again after a restart, until it is plugged in again', async () => {
    // Every open resets the board: a CH342 board of someone else's was reset at each daemon start.
    const file = join(mkdtempSync(join(tmpdir(), 'eye-verdicts-')), 'dial-ports.json')
    const first = make(undefined, new DialVerdicts(file))
    first.link.seen([eyePort()], first.open)
    await settle()
    first.eye.hello('harness')
    await settle()
    expect(first.logs).toEqual(['[eye] link · not an eye'])
    await first.link.stop()

    // The daemon restarted: a new link, and the store read again from its file.
    const next = make(undefined, new DialVerdicts(file))
    next.link.seen([eyePort()], next.open)
    await settle()
    expect(next.opens).toEqual([])
    // Plugged in again: a new attachment is opened.
    next.link.seen([eyePort(undefined, undefined, '2')], next.open)
    await settle()
    expect(next.opens).toHaveLength(1)
  })

  it('an Eye that once greeted is opened again after a restart, though a reopen of it never greeted', async () => {
    // A reopen that lands in a boot loop, download mode or a stall is silent: a real Eye must not be stranded 6 h by it.
    const file = join(mkdtempSync(join(tmpdir(), 'eye-verdicts-')), 'dial-ports.json')
    const first = make(undefined, new DialVerdicts(file))
    first.link.seen([eyePort()], first.open)
    await settle()
    first.eye.hello()
    await settle()
    first.eye.silent = true
    await vi.advanceTimersByTimeAsync(20_000)
    expect(first.opens).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(20_000)
    expect(first.logs).toEqual(['[eye] link · silent 20 s', '[eye] link · not an eye'])
    // This run leaves it alone: it is not opened at every scan.
    first.link.seen([eyePort()], first.open)
    await settle()
    expect(first.opens).toHaveLength(2)
    await first.link.stop()

    const next = make(undefined, new DialVerdicts(file))
    next.link.seen([eyePort()], next.open)
    await settle()
    expect(next.opens).toHaveLength(1)
  })

  it("with a store, the store alone judges: the fleet's clear after a flash opens the board again this run", async () => {
    const verdicts = new DialVerdicts()
    const { eye, link, open, opens } = make(undefined, verdicts)
    link.seen([eyePort()], open)
    await settle()
    eye.hello('harness')
    await settle()
    // While the stored verdict holds, the board is left alone.
    link.seen([eyePort()], open)
    await settle()
    expect(opens).toHaveLength(1)
    // Flashed (cableFleet's workedOn): the same attachment is opened again.
    verdicts.clear(eyePort())
    link.seen([eyePort()], open)
    await settle()
    expect(opens).toHaveLength(2)
  })

  it('a port with no attachment id is opened once per plug-in, with a store too: nothing says when its board changed', async () => {
    let now = 1_000_000
    const { eye, link, open, opens } = make(undefined, new DialVerdicts(undefined, () => now))
    const port: DialPort = { ...eyePort(), session: undefined }
    link.seen([port], open)
    await settle()
    eye.hello('harness')
    await settle()
    // Unplugged and listed again a minute later: opened once more.
    link.seen([], open)
    now += 60_000
    link.seen([port], open)
    await settle()
    expect(opens).toHaveLength(2)
    eye.hello('harness')
    await settle()
    // Listed on, past any pause: left alone while it stays plugged in.
    now += 11 * 60_000
    link.seen([port], open)
    await settle()
    expect(opens).toHaveLength(2)
  })

  it('a bad hello is not kept across a restart: it names the Eye, a firmware fault', async () => {
    const file = join(mkdtempSync(join(tmpdir(), 'eye-verdicts-')), 'dial-ports.json')
    const first = make(undefined, new DialVerdicts(file))
    first.link.seen([eyePort()], first.open)
    await settle()
    first.raw(encodeCableFrame(CableType.Json, Buffer.from(JSON.stringify({ t: 'hello', product: 'eye', fw: '0'.repeat(33), proto: 1, boot: 7 }))))
    await settle()
    expect(first.logs).toEqual(['[eye] link · bad hello'])
    await first.link.stop()

    const next = make(undefined, new DialVerdicts(file))
    next.link.seen([eyePort()], next.open)
    await settle()
    expect(next.opens).toHaveLength(1)
  })

  it("a hello naming the Eye that fails its checks is said as a bad hello, not another device's", async () => {
    const { eye, link, open, logs, opens, raw } = make()
    link.seen([eyePort()], open)
    await settle()
    // A firmware fault: fw past 32 characters.
    raw(encodeCableFrame(CableType.Json, Buffer.from(JSON.stringify({ t: 'hello', product: 'eye', fw: '0'.repeat(33), proto: 1, boot: 7 }))))
    await settle()
    expect(logs).toEqual(['[eye] link · bad hello'])
    expect(welcomes(eye)).toBe(0)
    await vi.advanceTimersByTimeAsync(20_000)
    link.seen([eyePort()], open)
    await settle()
    expect(logs).toEqual(['[eye] link · bad hello'])
    expect(opens).toHaveLength(1)
  })

  it('pings every 5 s; 20 s of silence reopens and says up(undefined)', async () => {
    const { eye, link, up, open, logs } = make()
    link.seen([eyePort()], open)
    await settle()
    eye.hello()
    await settle()
    const pings = () => eye.received.filter((m) => m.t === 'ping').length
    await vi.advanceTimersByTimeAsync(30_000)
    expect(pings()).toBe(6)
    // The pongs keep it open.
    expect(eye.opened).toBe(1)
    expect(up).toEqual(['eye:5A7B:2'])

    eye.silent = true
    await vi.advanceTimersByTimeAsync(19_999)
    expect(eye.opened).toBe(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(up).toEqual(['eye:5A7B:2', undefined])
    expect(logs).toContain('[eye] link · silent 20 s')
    expect(eye.opened).toBe(2)
    expect(link.send(LOOK)).toBe(false)
  })

  it('each open is a new boot: the reopened port is welcomed again', async () => {
    const { eye, link, up, open } = make()
    link.seen([eyePort()], open)
    await settle()
    eye.hello()
    await settle()
    eye.silent = true
    await vi.advanceTimersByTimeAsync(20_000)
    expect(eye.opened).toBe(2)
    eye.silent = false
    eye.hello()
    await settle()
    expect(welcomes(eye)).toBe(2)
    expect(up).toEqual(['eye:5A7B:2', undefined, 'eye:5A7B:2'])
    expect(link.send(LOOK)).toBe(true)
  })

  it('Img and Pcm frames go to data, Json messages to heard, and a frame of another type is dropped', async () => {
    const { eye, link, open, heard, data, raw, logs } = make()
    link.seen([eyePort()], open)
    await settle()
    // Before the welcome, nothing is handed on.
    raw(encodeCableFrame(CableType.Img, Buffer.from([1])))
    eye.fail(ASK, 'dark')
    eye.hello()
    await settle()
    // The eye.state the firmware sends right after the welcome, and not the fail sent before it.
    expect(heard).toEqual([{ t: 'eye.state', lens: 'clear', aimed: true, on: true }])
    heard.length = 0

    const jpeg = Buffer.alloc(20_000, 7)
    eye.image(ASK, jpeg)
    const pcm = Buffer.alloc(9_000, 3)
    eye.sound(ASK, pcm)
    raw(encodeCableFrame(CableType.Log, Buffer.from('I (12) boot')))
    raw(encodeCableFrame(CableType.Fw, Buffer.from([9])))
    raw(encodeCableFrame(CableType.Json, Buffer.from('{"t":"pong"}')))
    await settle()

    expect(heard.map((m) => m.t)).toEqual(['eye.frame.begin', 'eye.frame.end', 'eye.sound.begin', 'eye.sound.end'])
    expect(data.map((d) => d.kind)).toEqual(['img', 'img', 'img', 'pcm', 'pcm'])
    expect(Buffer.concat(data.filter((d) => d.kind === 'img').map((d) => d.bytes))).toEqual(jpeg)
    expect(Buffer.concat(data.filter((d) => d.kind === 'pcm').map((d) => d.bytes))).toEqual(pcm)
    expect(data.every((d) => d.bytes.length <= 8192)).toBe(true)
    expect(logs).toContain('[eye] fw · I (12) boot')
  })

  it("the Eye's log lines reach the log, printable and bounded; any other is dropped and counted", async () => {
    const { eye, link, open, logs, raw } = make()
    link.seen([eyePort()], open)
    await settle()
    const line = (text: string | Buffer) => raw(encodeCableFrame(CableType.Log, Buffer.from(text)))
    // Before the hello too: a boot's first lines say why it restarted.
    line('I (31) boot: rst:0xc\r\n')
    eye.hello()
    line('E (40) cam: \x1b[2J')
    line(Buffer.from([0x49, 0x20, 0xff]))
    line('x'.repeat(201))
    line('')
    line('W (50) ' + 'y'.repeat(193))
    await settle()
    expect(logs).toEqual(['[eye] fw · I (31) boot: rst:0xc', '[eye] fw · W (50) ' + 'y'.repeat(193)])

    // The count is said as the minute rolls over, with the total, though no line comes after.
    await vi.advanceTimersByTimeAsync(60_000)
    expect(logs.at(-1)).toBe('[eye] fw · dropped 4')
    line('\x07')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(logs.at(-1)).toBe('[eye] fw · dropped 5')
    expect(logs.filter((l) => l.startsWith('[eye] fw · dropped'))).toHaveLength(2)
  })

  it("the Eye's log lines are 60 a minute: the rest are counted, and said as the minute rolls over", async () => {
    const { eye, link, open, logs, raw } = make()
    link.seen([eyePort()], open)
    await settle()
    eye.hello()
    // A firmware looping at 921600 baud sends about 440 lines a second into the log every process shares.
    for (let i = 0; i < 100; i++) raw(encodeCableFrame(CableType.Log, Buffer.from(`E (${i}) cam: retry`)))
    await settle()
    expect(logs).toHaveLength(60)
    expect(logs.at(-1)).toBe('[eye] fw · E (59) cam: retry')

    await vi.advanceTimersByTimeAsync(60_000)
    expect(logs.slice(60)).toEqual(['[eye] fw · dropped 40'])
    raw(encodeCableFrame(CableType.Log, Buffer.from('I (1) boot')))
    await settle()
    expect(logs.at(-1)).toBe('[eye] fw · I (1) boot')
  })

  it('a name cut mid-emoji reaches the Eye as ?', async () => {
    const { eye, link, open } = make()
    link.seen([eyePort()], open)
    await settle()
    eye.hello()
    await settle()
    const half = '😀'.slice(0, 1)
    expect(link.send({ ...LOOK, agent: `Ada${half}` })).toBe(true)
    expect(link.send({ t: 'eye.queue', next: [{ agent: `${'😀'.slice(1)}Bo`, lab: 'OpenAI' }] })).toBe(true)
    expect(link.send({ t: 'eye.show', agent: 'Ada 😀', text: 'ok' })).toBe(true)
    expect(eye.received.slice(-3)).toEqual([
      { ...LOOK, agent: 'Ada?' },
      { t: 'eye.queue', next: [{ agent: '?Bo', lab: 'OpenAI' }] },
      { t: 'eye.show', agent: 'Ada 😀', text: 'ok' },
    ])
  })

  it('only the first Eye port is opened', async () => {
    const { eye, link, open, opens, logs } = make()
    const second = eyePort('/dev/cu.usbmodem9C9C0103', '9c9c')
    link.seen([eyePort(), second], open)
    await settle()
    link.seen([eyePort(), second], open)
    await settle()
    expect(opens).toEqual([eyePort().path])
    expect(logs.filter((l) => l === '[eye] link · second eye left alone')).toHaveLength(1)
    expect(eye.opened).toBe(1)
  })

  it('seen([]) closes the port', async () => {
    const { eye, link, open, up } = make()
    link.seen([eyePort()], open)
    await settle()
    eye.hello()
    await settle()
    link.seen([], open)
    await settle()
    expect(up).toEqual(['eye:5A7B:2', undefined])
    expect(link.send(LOOK)).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a write the port refuses closes the link and says up(undefined)', async () => {
    const { eye, link, up, logs } = make()
    let refuse = false
    const open: Parameters<EyeLink['seen']>[1] = async (port, onData, onClosed) => {
      const cable = await eye.open(port, onData, onClosed)
      return { ...cable, write: (bytes) => refuse ? Promise.reject(Object.assign(new Error('gone'), { code: 'EIO' })) : cable.write(bytes) }
    }
    link.seen([eyePort()], open)
    await settle()
    eye.hello()
    await settle()
    refuse = true
    expect(link.send(LOOK)).toBe(true)
    await settle()
    expect(logs).toContain('[eye] link · write failed (EIO)')
    expect(up).toEqual(['eye:5A7B:2', undefined])
    expect(link.send(LOOK)).toBe(false)
  })

  it('the Eye unplugged says up(undefined), and the next scan opens it again', async () => {
    const { eye, link, open, up } = make()
    link.seen([eyePort()], open)
    await settle()
    eye.hello()
    await settle()
    eye.unplug()
    await settle()
    expect(up).toEqual(['eye:5A7B:2', undefined])
    expect(vi.getTimerCount()).toBe(0)
    link.seen([eyePort(undefined, undefined, '2')], open)
    await settle()
    expect(eye.opened).toBe(2)
  })

  it('opens at most once every 5 s after a failure', async () => {
    const { link, logs } = make()
    let tries = 0
    const refused = async () => { tries++; return null }
    link.seen([eyePort()], refused)
    await settle()
    link.seen([eyePort()], refused)
    await settle()
    expect(tries).toBe(1)
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(5_000)
    link.seen([eyePort()], refused)
    await settle()
    expect(tries).toBe(2)

    // The fleet's null (the port held, USB not this account's) is no failed open: it is asked again every 5 s.
    for (let n = 3; n <= 6; n++) {
      await vi.advanceTimersByTimeAsync(5_000)
      link.seen([eyePort()], refused)
      await settle()
      expect(tries).toBe(n)
    }

    const thrown = async () => { tries++; throw Object.assign(new Error('busy'), { code: 'EBUSY' }) }
    await vi.advanceTimersByTimeAsync(5_000)
    link.seen([eyePort()], thrown)
    await settle()
    expect(tries).toBe(7)
    expect(logs).toContain('[eye] link · open failed (EBUSY)')
  })

  it('an Eye plugged in again after failed opens is tried at once, and its failure said again', async () => {
    const { link, logs } = make()
    let tries = 0
    const refused = async () => { tries++; throw Object.assign(new Error('denied'), { code: 'EACCES' }) }
    for (let second = 0; second < 120; second++) {
      link.seen([eyePort()], refused)
      await vi.advanceTimersByTimeAsync(1_000)
    }
    const before = tries
    // The person fixed the port's group and plugged it in again: a new attachment waits for no backoff of the last one.
    link.seen([eyePort(undefined, undefined, '2')], refused)
    await settle()
    expect(tries).toBe(before + 1)
    expect(logs.filter((l) => l === '[eye] link · open failed (EACCES)')).toHaveLength(2)
    // And its own failures wait 5 s first.
    await vi.advanceTimersByTimeAsync(5_000)
    link.seen([eyePort(undefined, undefined, '2')], refused)
    await settle()
    expect(tries).toBe(before + 2)
  })

  it('an open that keeps failing is tried less and less often and said once, until one succeeds', async () => {
    const { eye, link, logs, open } = make()
    let tries = 0
    // Linux: an account not in the port's group is refused every time.
    const refused = async () => { tries++; throw Object.assign(new Error('denied'), { code: 'EACCES' }) }
    const failures = () => logs.filter((l) => l.startsWith('[eye] link · open failed'))
    for (let second = 0; second < 600; second++) {
      link.seen([eyePort()], refused)
      await vi.advanceTimersByTimeAsync(1_000)
    }
    // Waits doubling from 5 s to 60 s: 13 tries in 10 min, where every 5 s was 120.
    expect(tries).toBeLessThanOrEqual(13)
    expect(failures()).toEqual(['[eye] link · open failed (EACCES)'])

    // An open that succeeds starts both over.
    await vi.advanceTimersByTimeAsync(60_000)
    link.seen([eyePort()], open)
    await settle()
    expect(eye.opened).toBe(1)
    eye.unplug()
    await settle()
    const before = tries
    link.seen([eyePort(undefined, undefined, '2')], refused)
    await settle()
    expect(failures()).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(5_000)
    link.seen([eyePort(undefined, undefined, '2')], refused)
    await settle()
    expect(tries).toBe(before + 2)
  })

  it('no timer runs with no Eye port', async () => {
    const { link, open } = make()
    link.seen([], open)
    await settle()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('stop closes the port and opens nothing after', async () => {
    const { eye, link, open, up } = make()
    link.seen([eyePort()], open)
    await settle()
    eye.hello()
    await settle()
    await link.stop()
    expect(up).toEqual(['eye:5A7B:2', undefined])
    link.seen([eyePort()], open)
    await settle()
    expect(eye.opened).toBe(1)
    expect(vi.getTimerCount()).toBe(0)
  })
})
