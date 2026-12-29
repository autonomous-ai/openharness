import type { ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { constants, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const io = vi.hoisted(() => ({ open: vi.fn(), close: vi.fn(), configure: vi.fn(), stream: vi.fn(), readdir: vi.fn(), lstat: vi.fn(), read: vi.fn(), access: vi.fn() }))
vi.mock('node:fs', async (original) => ({ ...await original<typeof import('node:fs')>(), openSync: io.open, closeSync: io.close, readdirSync: io.readdir, lstatSync: io.lstat, readSync: io.read }))
vi.mock('./portStream.js', () => ({ portStream: io.stream }))
vi.mock('./portAccess.js', () => ({ portAccessProblem: io.access }))
vi.mock('node:child_process', () => ({ execFile: io.configure }))

import {
  EYE_BAUD, SerialLink, SerialToolTimeoutError, createDarwinDialFinder, findDialPort, findDialPorts, findLinuxPorts, isEyePort, parseDarwinDialPorts,
  spawnBundledDevWatch, watchDialArrivals,
} from './serial.js'

function port(nativeFd = 43) {
  const stream = Object.assign(new EventEmitter(), {
    _handle: { fd: nativeFd },
    destroyed: false,
    write: vi.fn((_bytes: Uint8Array, done: (error?: Error) => void) => { queueMicrotask(() => done()); return true }),
    destroy: vi.fn(() => { queueMicrotask(() => stream.emit('close')); return stream }),
    unshift: vi.fn(),
  })
  io.stream.mockImplementation(function () { return stream })
  return stream
}
const tick = async () => { for (let i = 0; i < 10; i++) await Promise.resolve() }
const claimsPort = process.platform === 'darwin'

describe('event-driven serial link', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    io.open.mockReturnValue(42)
    if (claimsPort) io.open.mockReturnValueOnce(41)
    io.configure.mockImplementation((_cmd, _args, _options, callback) => callback(null, '', ''))
    // The far end is there and has said nothing yet.
    io.read.mockImplementation(() => { throw Object.assign(new Error('EAGAIN'), { code: 'EAGAIN' }) })
  })
  afterEach(() => { vi.useRealTimers(); vi.resetAllMocks() })

  it('refuses a port whose far end is gone before the stream reopens it, which would wait for it forever', async () => {
    port()
    io.read.mockReturnValueOnce(0)
    await expect(SerialLink.open('/dev/fake', vi.fn(), vi.fn())).rejects.toMatchObject({ code: 'EOF' })
    expect(io.stream).not.toHaveBeenCalled()
    expect(io.close).toHaveBeenCalledWith(42)
    io.open.mockReturnValue(42)
    if (claimsPort) io.open.mockReturnValueOnce(41)
    io.read.mockImplementationOnce(() => { throw Object.assign(new Error('EIO'), { code: 'EIO' }) })
    await expect(SerialLink.open('/dev/fake', vi.fn(), vi.fn())).rejects.toMatchObject({ code: 'EIO' })
    expect(io.stream).not.toHaveBeenCalled()
  })

  it('hands the stream what the dial said before the port opened, ahead of the rest', async () => {
    const stream = port()
    io.read.mockImplementationOnce((_fd: number, buffer: Buffer) => buffer.write('hello', 0))
    await SerialLink.open('/dev/fake', vi.fn(), vi.fn())
    expect(stream.unshift).toHaveBeenCalledWith(Buffer.from('hello'))
  })

  it('stays idle without a timer, preserves raw bytes, and closes the duplicate descriptor', async () => {
    const stream = port(), received = vi.fn(), closed = vi.fn()
    const link = await SerialLink.open('/dev/fake', received, closed)
    expect(io.open).toHaveBeenCalledWith('/dev/fake', constants.O_RDWR | constants.O_NOCTTY | constants.O_NONBLOCK)
    expect(io.close).toHaveBeenCalledExactlyOnceWith(42)
    expect(io.stream).toHaveBeenCalledWith(42)
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(received).not.toHaveBeenCalled()
    expect(stream.write).not.toHaveBeenCalled()
    const bytes = Buffer.from([0, 3, 13, 10, 127, 128, 255])
    stream.emit('data', bytes)
    expect(received).toHaveBeenCalledExactlyOnceWith(bytes)
    await link.close()
    expect(closed).toHaveBeenCalledExactlyOnceWith('closed')
    expect(stream.destroy).toHaveBeenCalledTimes(1)
  })

  it('does not close a descriptor adopted directly by the native stream', async () => {
    const stream = port(42)
    const link = await SerialLink.open('/dev/fake', vi.fn(), vi.fn())
    expect(io.close).not.toHaveBeenCalled()
    await link.close()
    if (claimsPort) expect(io.close).toHaveBeenCalledExactlyOnceWith(41)
    else expect(io.close).not.toHaveBeenCalled()
    expect(stream.destroy).toHaveBeenCalledTimes(1)
  })

  it('closes the descriptor if native stream construction fails', async () => {
    io.stream.mockImplementation(function () { throw new Error('TTY unavailable') })
    await expect(SerialLink.open('/dev/fake', vi.fn(), vi.fn())).rejects.toThrow('TTY unavailable')
    expect(io.close.mock.calls).toEqual(claimsPort ? [[42], [41]] : [[42]])
  })

  it('releases the native stream if closing the original descriptor fails', async () => {
    const stream = port()
    io.close.mockImplementation(() => { throw new Error('close failed') })
    await expect(SerialLink.open('/dev/fake', vi.fn(), vi.fn())).rejects.toThrow('close failed')
    expect(io.close).toHaveBeenCalledTimes(claimsPort ? 2 : 1)
    expect(stream.destroy).toHaveBeenCalledTimes(1)
  })

  it('does not open a port that could not be configured raw', async () => {
    io.configure.mockImplementation((_cmd, _args, _options, callback) => callback(new Error('stty failed')))
    await expect(SerialLink.open('/dev/fake', vi.fn(), vi.fn())).rejects.toThrow('stty failed')
    if (claimsPort) {
      expect(io.open).toHaveBeenCalledTimes(1)
      expect(io.close).toHaveBeenCalledExactlyOnceWith(41)
    } else expect(io.open).not.toHaveBeenCalled()
    expect(io.stream).not.toHaveBeenCalled()
  })

  it('opens at a baud only when asked', async () => {
    port()
    await SerialLink.open('/dev/fake', vi.fn(), vi.fn())
    port()
    await SerialLink.open('/dev/fake', vi.fn(), vi.fn(), { baud: EYE_BAUD })
    const flag = process.platform === 'darwin' ? '-f' : '-F'
    const [plain, fast] = io.configure.mock.calls.filter(([cmd]) => cmd === 'stty').map(([, args]) => args as string[])
    expect(plain).toEqual([flag, '/dev/fake', 'raw', 'clocal', '-echo', '-echoe', '-echok', '-echoctl', '-echoke', 'min', '1', 'time', '0'])
    expect(fast).toEqual([flag, '/dev/fake', '921600', 'cs8', '-parenb', '-cstopb', ...plain!.slice(2)])
  })

  it('on Linux, holds the Eye\'s port open across stty until the link closes, and a dial\'s not', async () => {
    // stty's close is otherwise the tty's last: with hupcl it drops DTR and RTS, the CH342's lines to the ESP32's reset.
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
    Object.defineProperty(process, 'platform', { value: 'linux' })
    try {
      io.open.mockReset()
      io.open.mockReturnValueOnce(41).mockReturnValue(42)
      let opensAtStty = -1
      io.configure.mockImplementation((_cmd, _args, _options, callback) => { opensAtStty = io.open.mock.calls.length; callback(null, '', '') })
      port()
      const link = await SerialLink.open('/dev/ttyACM0', vi.fn(), vi.fn(), { baud: EYE_BAUD })
      expect(io.open.mock.calls[0]).toEqual(['/dev/ttyACM0', constants.O_RDWR | constants.O_NOCTTY | constants.O_NONBLOCK])
      expect(opensAtStty).toBe(1)
      expect(io.close).toHaveBeenCalledExactlyOnceWith(42)
      await link.close()
      expect(io.close.mock.calls).toEqual([[42], [41]])

      io.open.mockClear()
      port()
      await SerialLink.open('/dev/ttyACM1', vi.fn(), vi.fn())
      expect(io.open).toHaveBeenCalledTimes(1)
    } finally { Object.defineProperty(process, 'platform', platform) }
  })

  it('on Windows, open with a baud runs harness-serial open COMn 921600', async () => {
    const command = vi.fn(() => null)
    await expect(SerialLink.openWindows('COM7', vi.fn(), vi.fn(), command, { baud: EYE_BAUD })).rejects.toMatchObject({ code: 'ENOENT' })
    expect(command).toHaveBeenCalledExactlyOnceWith(['open', 'COM7', '921600'])
  })

  it('refuses a port the account may not open before claiming it or running stty', async () => {
    const denied = Object.assign(new Error('No access to the dial yet. Log out and in.'), { code: 'EACCES' })
    io.access.mockReturnValue(denied)
    await expect(SerialLink.open('/dev/fake', vi.fn(), vi.fn())).rejects.toBe(denied)
    expect(io.access).toHaveBeenCalledExactlyOnceWith('/dev/fake')
    expect(io.configure).not.toHaveBeenCalled()
    expect(io.open).not.toHaveBeenCalled()
  })

  it('gives up on an stty that never answers, kills it and lets the claim go', async () => {
    io.configure.mockImplementation(() => {}) // stty hangs: no callback, ever
    let outcome: unknown
    SerialLink.open('/dev/fake', vi.fn(), vi.fn()).then(() => { outcome = 'opened' }, (error) => { outcome = error })
    await vi.advanceTimersByTimeAsync(4_999)
    expect(outcome).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    expect(outcome).toBeInstanceOf(SerialToolTimeoutError)
    expect(String(outcome)).toBe('SerialToolTimeoutError: stty did not answer in 5 s')
    // execFile's own timeout is what kills the child; the race above only ends the wait.
    expect(io.configure.mock.calls[0][2]).toMatchObject({ timeout: 5000 })
    if (claimsPort) expect(io.close).toHaveBeenCalledExactlyOnceWith(41)
    expect(io.stream).not.toHaveBeenCalled()
  })

  it.skipIf(!claimsPort)('refuses a competing claim before stty can touch the port', async () => {
    io.open.mockReset().mockImplementation(() => { throw Object.assign(new Error('busy'), { code: 'EAGAIN' }) })
    await expect(SerialLink.open('/dev/fake', vi.fn(), vi.fn())).rejects.toMatchObject({ code: 'EAGAIN' })
    expect(io.configure).not.toHaveBeenCalled()
    expect(io.stream).not.toHaveBeenCalled()
    expect(io.close).not.toHaveBeenCalled()
  })

  it.skipIf(!claimsPort)('holds the kernel claim until the native stream has actually closed', async () => {
    const stream = port()
    stream.destroy.mockImplementation(() => stream)
    const link = await SerialLink.open('/dev/fake', vi.fn(), vi.fn())
    expect(io.open.mock.calls[0]).toEqual(['/dev/fake', constants.O_RDWR | constants.O_NOCTTY | constants.O_NONBLOCK | 0x20])
    const closing = link.close()
    await tick()
    expect(io.close.mock.calls).toEqual([[42]])
    stream.emit('close')
    await closing
    expect(io.close.mock.calls).toEqual([[42], [41]])
    await link.close()
    expect(io.close.mock.calls).toEqual([[42], [41]])
  })

  it.skipIf(!claimsPort)('releases the claim if opening the stream descriptor fails', async () => {
    io.open.mockReset().mockReturnValueOnce(41).mockImplementationOnce(() => { throw new Error('port disappeared') })
    await expect(SerialLink.open('/dev/fake', vi.fn(), vi.fn())).rejects.toThrow('port disappeared')
    expect(io.close).toHaveBeenCalledExactlyOnceWith(41)
    expect(io.stream).not.toHaveBeenCalled()
  })

  it('preserves frame order and waits for the backpressured frame to finish', async () => {
    const stream = port(), completions: Array<(error?: Error) => void> = []
    stream.write.mockImplementation((_bytes, done) => { completions.push(done); return false })
    const link = await SerialLink.open('/dev/fake', vi.fn(), vi.fn())
    const first = Buffer.from([1, 2, 3]), second = Buffer.from([4, 5])
    const writes = Promise.all([link.write(first), link.write(second)])
    await tick()
    expect(stream.write.mock.calls.map(([bytes]) => bytes)).toEqual([first])
    completions.shift()!()
    await tick()
    expect(stream.write.mock.calls.map(([bytes]) => bytes)).toEqual([first, second])
    completions.shift()!()
    await writes
    await link.close()
  })

  it('rejects interrupted and queued frames on close without issuing another write', async () => {
    const stream = port()
    let writing!: (error?: Error) => void
    stream.write.mockImplementation((_bytes, done) => { writing = done; return false })
    stream.destroy.mockImplementation(() => {
      queueMicrotask(() => { writing(new Error('port closed')); stream.emit('close') })
      return stream
    })
    const closed = vi.fn(), link = await SerialLink.open('/dev/fake', vi.fn(), closed)
    const writes = Promise.allSettled([link.write(Buffer.from('first')), link.write(Buffer.from('second'))])
    await tick()
    const closing = link.close('user closed')
    expect(link.isOpen).toBe(false)
    expect(link.close('duplicate')).toBe(closing)
    await closing
    expect((await writes).map(result => result.status)).toEqual(['rejected', 'rejected'])
    expect(stream.write).toHaveBeenCalledTimes(1)
    expect(stream.destroy).toHaveBeenCalledTimes(1)
    expect(closed).toHaveBeenCalledExactlyOnceWith('user closed')
    await expect(link.write(Buffer.from('late'))).rejects.toThrow('port closed')
  })

  it.each(['end', 'close'])('handles unexpected %s once and ignores late data', async event => {
    const stream = port(), closed = vi.fn(), received = vi.fn()
    const link = await SerialLink.open('/dev/fake', received, closed)
    stream.emit(event)
    stream.emit('data', Buffer.from('late'))
    await link.close('duplicate')
    expect(closed).toHaveBeenCalledExactlyOnceWith('end of stream')
    expect(received).not.toHaveBeenCalled()
    expect(stream.destroy).toHaveBeenCalledTimes(event === 'end' ? 1 : 0)
  })

  it.each(['requested', 'native'])('rejects a cancelled write with no callback error after %s close', async mode => {
    const stream = port()
    let complete!: (error?: Error) => void
    stream.write.mockImplementation((_bytes, done) => { complete = done; return false })
    const link = await SerialLink.open('/dev/fake', vi.fn(), vi.fn())
    const writing = expect(link.write(Buffer.from('interrupted'))).rejects.toThrow('port closed')
    await tick()
    if (mode === 'requested') await link.close('user closed')
    else stream.destroyed = true // Native destruction can precede the error/close events.
    complete()
    await writing
    await link.close()
  })

  it.each(['EIO', undefined])('preserves disconnect error %s and does not deliver data after close', async code => {
    const stream = port(), closed = vi.fn(), received = vi.fn()
    const link = await SerialLink.open('/dev/fake', received, closed)
    stream.emit('error', Object.assign(new Error('unplugged'), { code }))
    stream.emit('data', Buffer.from('late'))
    await link.close()
    expect(closed).toHaveBeenCalledExactlyOnceWith(code ?? 'Error')
    expect(received).not.toHaveBeenCalled()
  })

  it('closes when a data consumer throws, preserving the original behavior', async () => {
    const stream = port(), closed = vi.fn()
    const link = await SerialLink.open('/dev/fake', () => { throw new Error('bad frame') }, closed)
    stream.emit('data', Buffer.from('broken'))
    await link.close()
    expect(closed).toHaveBeenCalledExactlyOnceWith('Error')
  })

  it('propagates a write failure without stranding the next queued frame', async () => {
    const stream = port()
    stream.write.mockImplementationOnce((_bytes, done) => { queueMicrotask(() => done(new Error('write failed'))); return false })
    const link = await SerialLink.open('/dev/fake', vi.fn(), vi.fn())
    const writes = await Promise.allSettled([link.write(Buffer.from('first')), link.write(Buffer.from('second'))])
    expect(writes[0]).toMatchObject({ status: 'rejected', reason: new Error('write failed') })
    expect(writes[1].status).toBe('fulfilled')
    await link.close()
  })
})

describe('macOS dial discovery wiring', () => {
  const dump = `+-o Tim <class IOUSBHostDevice>
  "idVendor" = 12346
  "idProduct" = 4097
  +-o serial
    "IOCalloutDevice" = "/dev/cu.usbmodem1101"`
  afterEach(() => vi.resetAllMocks())

  it.skipIf(process.platform !== 'darwin')('stats only cu.* entries, gates ioreg on them and keeps the error text', async () => {
    io.readdir.mockReturnValue(['cu.usbmodem1101', 'tty.usbmodem1101', 'null'])
    io.lstat.mockReturnValue({ ino: 900, rdev: 7 })
    io.configure.mockImplementation((_c, _a, _o, cb) => cb(null, { stdout: dump, stderr: '' }))
    await findDialPorts()
    await findDialPorts()
    expect(io.configure).toHaveBeenCalledTimes(1)
    expect(io.configure.mock.calls[0].slice(0, 2)).toEqual(['ioreg', ['-r', '-c', 'IOSerialBSDClient', '-t', '-w0', '-l']])
    expect(io.configure.mock.calls[0][2]).toMatchObject({ timeout: 5000 })
    expect(io.lstat.mock.calls.every(([path]) => path === '/dev/cu.usbmodem1101')).toBe(true)
    expect(io.lstat).toHaveBeenCalled()

    io.lstat.mockReturnValue({ ino: 901, rdev: 7 })
    io.configure.mockImplementation((_c, _a, _o, cb) => cb(new Error('boom')))
    await expect(findDialPorts()).rejects.toThrow('Could not enumerate USB dials')
    io.configure.mockImplementation((_c, _a, _o, cb) => cb(null, { stdout: dump, stderr: '' }))
    await expect(findDialPorts()).resolves.toHaveLength(1)
    expect(io.configure).toHaveBeenCalledTimes(3)
  })
})

// The Watcher's CH342 (1a86:55d2) carries two channels under one USB serial number: MI_00, likely the Himax's, and
// MI_02, the ESP32-S3's. Only MI_02 is the Eye; its sibling is never returned. The serial number here is made up.
describe('the Eye\'s port', () => {
  const ch342 = readFileSync(fileURLToPath(new URL('./__fixtures__/ioregCh342.txt', import.meta.url)), 'utf8')
  const dial = readFileSync(fileURLToPath(new URL('./__fixtures__/ioregSerialClients.txt', import.meta.url)), 'utf8')
  const eye = { path: '/dev/cu.usbmodemA1B2C3D0103', vendorId: 0x1a86, productId: 0x55d2, serialNumber: 'A1B2C3D010', session: '26004684572539', iface: 2 }

  it('macOS: a CH342 gives the callout under interface 3 alone', () => {
    const ports = parseDarwinDialPorts(ch342)
    expect(ports).toEqual([eye])
    expect(ports.map(({ path }) => path)).not.toContain('/dev/cu.usbmodemA1B2C3D0101')
    expect(isEyePort(ports[0]!)).toBe(true)
  })

  // CableSession's own opener takes the first port findDialPort answers; on a desk with the Eye found first, that was the Eye.
  it('findDialPort never answers with the Eye, even when the Eye is found first', async () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    try {
      io.readdir.mockReturnValue(['cu.usbmodemA1B2C3D0103', 'cu.usbmodem21101'])
      io.lstat.mockReturnValue({ ino: 990, rdev: 9 })
      io.configure.mockImplementation((_c, _a, _o, cb) => cb(null, { stdout: ch342 + dial, stderr: '' }))
      expect(await findDialPort()).toMatchObject({ path: '/dev/cu.usbmodem21101', vendorId: 0x303a })
      io.lstat.mockReturnValue({ ino: 991, rdev: 9 })
      io.configure.mockImplementation((_c, _a, _o, cb) => cb(null, { stdout: ch342, stderr: '' }))
      expect(await findDialPort()).toBeNull()
    } finally {
      Object.defineProperty(process, 'platform', platform)
      vi.resetAllMocks()
    }
  })

  it('macOS: a dial beside the Eye is returned as today, and a CH342 callout with no interface read is skipped', () => {
    const ports = parseDarwinDialPorts(dial + ch342)
    expect(ports).toEqual([{ path: '/dev/cu.usbmodem21101', vendorId: 0x303a, productId: 0x1001, serialNumber: 'AA:BB:CC:DD:EE:01', session: '26004684572539' }, eye])
    expect(isEyePort(ports[0]!)).toBe(false)
    expect(parseDarwinDialPorts(ch342.replace(/^.*"bInterfaceNumber".*$/gm, ''))).toEqual([])
  })

  describe('Linux', () => {
    let root = ''
    beforeEach(async () => {
      const fs = await vi.importActual<typeof import('node:fs')>('node:fs')
      io.readdir.mockImplementation(fs.readdirSync)
      root = mkdtempSync(join(tmpdir(), 'serial-sys-'))
    })
    afterEach(() => { vi.resetAllMocks(); if (root) rmSync(root, { recursive: true, force: true }) })

    // The kernel's layout: /sys/class/tty/ttyACMn links into the USB device's tree, and its `device` is the interface
    // cdc_acm bound, the control interface (`…:1.0`, `…:1.2`), with the ids one level up on the USB device.
    function usbDevice(name: string, ids: { vendor: string; product: string; serial: string; devnum: string }) {
      const dir = join(root, 'devices', 'usb1', name)
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'idVendor'), `${ids.vendor}\n`)
      writeFileSync(join(dir, 'idProduct'), `${ids.product}\n`)
      writeFileSync(join(dir, 'serial'), `${ids.serial}\n`)
      writeFileSync(join(dir, 'busnum'), '1\n')
      writeFileSync(join(dir, 'devnum'), `${ids.devnum}\n`)
      return (iface: string, tty: string) => {
        const intf = join(dir, `${name}:1.${Number.parseInt(iface, 16)}`)
        mkdirSync(join(intf, 'tty', tty), { recursive: true })
        writeFileSync(join(intf, 'bInterfaceNumber'), `${iface}\n`)
        symlinkSync('../..', join(intf, 'tty', tty, 'device'))
        mkdirSync(join(root, 'class', 'tty'), { recursive: true })
        symlinkSync(join(intf, 'tty', tty), join(root, 'class', 'tty', tty))
      }
    }

    it.skipIf(process.platform === 'win32')('Linux: interface 02 of 1a86:55d2 is the Eye and 00 is not', () => {
      const ch342Device = usbDevice('1-1', { vendor: '1a86', product: '55d2', serial: 'A1B2C3D010', devnum: '7' })
      ch342Device('00', 'ttyACM0')
      ch342Device('02', 'ttyACM1')
      usbDevice('1-2', { vendor: '303a', product: '1001', serial: 'AA:BB:CC:DD:EE:01', devnum: '8' })('00', 'ttyACM2')
      const ports = findLinuxPorts(join(root, 'class', 'tty')).sort((a, b) => a.path.localeCompare(b.path))
      expect(ports).toEqual([
        { path: '/dev/ttyACM1', vendorId: 0x1a86, productId: 0x55d2, serialNumber: 'A1B2C3D010', session: '1:7', iface: 2 },
        { path: '/dev/ttyACM2', vendorId: 0x303a, productId: 0x1001, serialNumber: 'AA:BB:CC:DD:EE:01', session: '1:8' },
      ])
      expect(ports.map(isEyePort)).toEqual([true, false])
    })
  })
})

describe('an ioreg that never answers', () => {
  const dump = `+-o Tim <class IOUSBHostDevice>
  "idVendor" = 12346
  "idProduct" = 4097
  +-o serial
    "IOCalloutDevice" = "/dev/cu.usbmodem1101"`
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('rejects with a named error after 5 s, and the next scan runs ioreg again', async () => {
    const runIoreg = vi.fn<() => Promise<string>>().mockReturnValueOnce(new Promise(() => {})).mockResolvedValue(dump)
    const find = createDarwinDialFinder({ listDev: () => ['cu.usbmodem1101:900:7'], runIoreg, now: () => Date.now() })
    let outcome: unknown
    find().then(() => { outcome = 'found' }, (error) => { outcome = error })
    await vi.advanceTimersByTimeAsync(4_999)
    expect(outcome).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    expect(outcome).toBeInstanceOf(SerialToolTimeoutError)
    expect(String(outcome)).toBe('SerialToolTimeoutError: ioreg did not answer in 5 s')
    expect(await find()).toEqual([{ path: '/dev/cu.usbmodem1101', vendorId: 0x303a, productId: 0x1001 }])
    expect(runIoreg).toHaveBeenCalledTimes(2)
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('a device arriving, as the OS says it', () => {
  function devWatch() {
    const watcher = Object.assign(new EventEmitter(), { close: vi.fn() })
    let heard!: (event: string, name: string | null) => void
    const watch = vi.fn((_dir: string, _options: unknown, listener: typeof heard) => { heard = listener; return watcher })
    return { watcher, watch, hear: (name: string | null, event = 'rename') => heard(event, name) }
  }

  // The /dev watch helper's process as watchDialArrivals uses it: its stdout, its stdin, its kill.
  function helper() {
    return Object.assign(new EventEmitter(), {
      stdout: Object.assign(new EventEmitter(), { setEncoding: vi.fn() }),
      stdin: Object.assign(new EventEmitter(), { end: vi.fn() }),
      kill: vi.fn(),
    })
  }
  function onMac(start: () => Promise<unknown> | null) {
    const dev = devWatch()
    const signal = vi.fn()
    const log = vi.fn()
    const spawnDevWatch = vi.fn(start as () => Promise<ChildProcess> | null)
    const off = watchDialArrivals(signal, log, { platform: 'darwin', watch: dev.watch, spawnDevWatch })
    return { dev, signal, log, spawnDevWatch, off }
  }
  const NEXT = ' — a new dial is found by the next scan'

  it('on Linux is a new USB serial node in /dev, and nothing else there', () => {
    const dev = devWatch()
    const signal = vi.fn()
    const off = watchDialArrivals(signal, vi.fn(), { platform: 'linux', watch: dev.watch, spawnDevWatch: vi.fn() })
    expect(dev.watch).toHaveBeenCalledWith('/dev', { persistent: false }, expect.any(Function))
    for (const name of ['ttyACM0', 'ttyUSB3', 'ttyS0', 'tty1', 'shm', null]) dev.hear(name)
    expect(signal).toHaveBeenCalledTimes(2)
    off?.()
    expect(dev.watcher.close).toHaveBeenCalledTimes(1)
  })

  it('on Linux is not a write to a dial already open, which a /dev watch hears as a change before Linux 6.19', () => {
    const dev = devWatch()
    const signal = vi.fn()
    watchDialArrivals(signal, vi.fn(), { platform: 'linux', watch: dev.watch, spawnDevWatch: vi.fn() })
    dev.hear('ttyACM0', 'change')
    expect(signal).not.toHaveBeenCalled()
  })

  it('on Linux, a /dev watch that fails is closed and said once, leaving the scan timer', () => {
    const dev = devWatch()
    const log = vi.fn()
    watchDialArrivals(vi.fn(), log, { platform: 'linux', watch: dev.watch, spawnDevWatch: vi.fn() })
    dev.watcher.emit('error', Object.assign(new Error('too many'), { code: 'EMFILE' }))
    expect(dev.watcher.close).toHaveBeenCalledTimes(1)
    expect(log).toHaveBeenCalledExactlyOnceWith('cable: /dev watch failed (EMFILE) — a new dial is found by the next scan')
  })

  it('on macOS, each line from the /dev watch helper is an arrival', async () => {
    const child = helper()
    const mac = onMac(() => Promise.resolve(child))
    await tick()
    expect(child.stdout.setEncoding).toHaveBeenCalledWith('utf8')
    for (const chunk of ['{"schema":1,"mode":"watch"}\n', 'dev\n', 'de', 'v\ndev\n', 'devx\n']) child.stdout.emit('data', chunk)
    expect(mac.signal).toHaveBeenCalledTimes(3)
    expect(mac.log).not.toHaveBeenCalled()
    expect(mac.dev.watch).not.toHaveBeenCalled()
  })

  it('on macOS, a build with no /dev watch helper watches nothing and says nothing', () => {
    const mac = onMac(() => null)
    expect(mac.off).toBeUndefined()
    expect(mac.spawnDevWatch).toHaveBeenCalledOnce()
    expect(mac.dev.watch).not.toHaveBeenCalled()
    expect(mac.log).not.toHaveBeenCalled()
  })

  it('a build that pins no /dev watch helper has none to spawn', () => {
    expect(spawnBundledDevWatch()).toBeNull()
  })

  it.each([
    [1, null, 'exit 1'],
    [null, 'SIGKILL', 'SIGKILL'],
  ])('on macOS, a helper that exits (%s, %s) is said once, and nothing more signals', async (code, killedBy, kind) => {
    const child = helper()
    const mac = onMac(() => Promise.resolve(child))
    await tick()
    child.emit('exit', code, killedBy)
    child.stdout.emit('data', 'dev\n')
    child.emit('error', Object.assign(new Error('gone'), { code: 'ENOENT' }))
    expect(mac.log).toHaveBeenCalledExactlyOnceWith(`cable: /dev watch ended (${kind})` + NEXT)
    expect(mac.signal).not.toHaveBeenCalled()
  })

  it.each([
    ['its pinned bytes cannot be written', 'HELPER_UNAVAILABLE'],
    ['it cannot be spawned', 'ENOENT'],
  ])('on macOS, a helper that cannot start because %s is said once', async (_, code) => {
    const error = Object.assign(new Error('cannot start'), { code })
    const child = helper()
    // Extraction rejects the start; a spawn that fails hands back the child, which then emits 'error', as Node's does.
    const spawned = code === 'ENOENT'
    const mac = onMac(() => spawned ? Promise.resolve(child) : Promise.reject(error))
    await tick()
    if (spawned) { child.emit('error', error); child.emit('exit', 1, null) }
    child.stdout.emit('data', 'dev\n')
    expect(mac.log).toHaveBeenCalledExactlyOnceWith(`cable: /dev watch ended (${code})` + NEXT)
    expect(mac.signal).not.toHaveBeenCalled()
  })

  it('on macOS, the unsubscribe ends the helper\'s stdin and kills it, and its exit says nothing', async () => {
    const child = helper()
    const mac = onMac(() => Promise.resolve(child))
    await tick()
    mac.off!()
    expect(child.stdin.end).toHaveBeenCalledOnce()
    expect(child.kill).toHaveBeenCalledOnce()
    child.stdin.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }))
    child.emit('exit', null, 'SIGTERM')
    child.stdout.emit('data', 'dev\n')
    expect(mac.log).not.toHaveBeenCalled()
    expect(mac.signal).not.toHaveBeenCalled()
  })

  it('on macOS, an unsubscribe before the helper started kills it when it comes, and nothing signals', async () => {
    const child = helper()
    let started!: (child: unknown) => void
    const mac = onMac(() => new Promise((resolve) => { started = resolve }))
    mac.off!()
    started(child)
    await tick()
    expect(child.stdin.end).toHaveBeenCalledOnce()
    expect(child.kill).toHaveBeenCalledOnce()
    // A spawn that failed says so after the child is handed back: unheard, it would throw in the devices process.
    child.emit('error', Object.assign(new Error('spawn'), { code: 'ENOENT' }))
    child.stdout.emit('data', 'dev\n')
    expect(mac.signal).not.toHaveBeenCalled()
    expect(mac.log).not.toHaveBeenCalled()
  })

  it('on macOS, a line longer than 64 bytes is dropped and the next one still counts', async () => {
    const child = helper()
    const mac = onMac(() => Promise.resolve(child))
    await tick()
    child.stdout.emit('data', 'x'.repeat(100))
    child.stdout.emit('data', 'dev\ndev\n')
    expect(mac.signal).toHaveBeenCalledTimes(1)
  })
})
