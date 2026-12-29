/**
 * A dial's plain text in its log (#5469): what a boot loop or a panic printed outside frames is kept as the device's own
 * lines, redacted and bounded; a broken frame's bytes, where a person's words can be, never are.
 */
import { describe, expect, it, vi } from 'vitest'
import { CRASH_BYTES, CRASH_LINES, DialPlainText, HEAD_PORTS, PLAIN_BYTES, PLAIN_EVERY_MS, PLAIN_LINES, PLAIN_PER_HOUR, plainHead } from './dialPlainText.js'

// Each test its own dial: the cap is per dial, across sessions.
let dials = 0
const fresh = (): DialPlainText => new DialPlainText(`dial-${++dials}`)

const feed = (plain: DialPlainText, text: string | Buffer): void => {
  plain.feed(typeof text === 'string' ? Buffer.from(text, 'latin1') : text)
}

// One boot of a looping Pro as its console prints it: the ROM, the bootloader, colour-coded log lines and a panic.
const BOOT = [
  'ESP-ROM:esp32p4-eco2-20240710',
  'rst:0xc (SW_CPU_RESET),boot:0x30f (SPI_FAST_FLASH_BOOT)',
  'load:0x4ff33ce0,len:0x164c',
  'entry 0x4ff2a3d4',
  '\x1b[0;32mI (2510) boot: reset reason: software (esp_restart)\x1b[0m',
  '\x1b[0;33mW (2422) boot: last 4096 bytes of log before that reset follow\x1b[0m',
  'I (2431) fw: reading /spiffs/config/agents.json for fix-login',
  'E (2440) cable: owner dev@example.com token ghp_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789',
  "Guru Meditation Error: Core  0 panic'ed (Load access fault). Exception was unhandled.",
  'MEPC    : 0x480075d6  RA      : 0x48007674',
  'assert failed: i2s_channel_disable C:\\esp\\idf\\components\\esp_driver_i2s\\i2s_common.c:1234',
  'Rebooting...',
].join('\r\n') + '\r\n'

describe('a dial\'s plain text (#5469)', () => {
  it('keeps a boot loop\'s ROM, log and panic lines, with their kinds and timestamps, and drops a JSON-ish line', () => {
    const plain = fresh()
    feed(plain, BOOT)
    // A frame of the dial's that arrived broken: its JSON is stepped over as noise, and its words are the person's.
    feed(plain, '{"t":"turn.send","agentId":"a1","text":"SECRET-TEXT-MARKER ship it"}\n')
    feed(plain, 'I (2450) pro_cable: agents: 3 "quoted words"\n')
    const tail = plain.take(0)
    expect(tail).not.toBeNull()
    expect(tail!.lines).toEqual([
      'ESP-ROM:esp32p4-eco2-20240710',
      'rst:0xc (SW_CPU_RESET),boot:0x30f (SPI_FAST_FLASH_BOOT)',
      'load:0x4ff33ce0,len:0x164c',
      'entry 0x4ff2a3d4',
      'I (2510) boot: reset reason: software (esp_restart)',
      'W (2422) boot: last 4096 bytes of log before that reset follow',
      'I (2431) fw: reading <path> for fix-login',
      'E (2440) cable: owner <email> token <token>',
      "Guru Meditation Error: Core  0 panic'ed (Load access fault). Exception was unhandled.",
      'MEPC    : 0x480075d6  RA      : 0x48007674',
      'assert failed: i2s_channel_disable <path>',
      'Rebooting...',
    ])
    expect(tail!.held).toBe(0)
    const all = tail!.lines.join('\n')
    expect(all).not.toContain('SECRET')
    expect(all).not.toContain('quoted')
  })

  it('keeps no line of any other shape: prose, a broken frame\'s binary, an over-long line', () => {
    const plain = fresh()
    feed(plain, 'hello there, this is just some words\n')
    feed(plain, Buffer.concat([Buffer.from([0xa5, 0x01, 0x00, 0x20]), Buffer.from('I (0) x: glued to binary\n')]))   // spoiled whole
    feed(plain, Buffer.concat([Buffer.from([0xa5, 0x01, 0x0a]), Buffer.from('I (1) x: kept after binary\n')]))
    feed(plain, 'I (2) tag: ' + 'y'.repeat(600) + '\n')
    feed(plain, 'Iamnotalog (3) tag: no\n')
    expect(plain.take(0)!.lines).toEqual(['I (1) x: kept after binary'])
  })

  it('reads a line split across chunks and a colour code split across them', () => {
    const plain = fresh()
    feed(plain, '\x1b[0;3')
    feed(plain, '1mE (77) pro')
    feed(plain, ': fault\x1b[0m\n')
    expect(plain.take(0)!.lines).toEqual(['E (77) pro: fault'])
  })

  it('cuts a kept line at 200 characters', () => {
    const plain = fresh()
    feed(plain, 'I (9) tag: ' + 'word '.repeat(60) + '\n')
    const [line] = plain.take(0)!.lines
    expect(line.length).toBe(200)
  })

  it('holds its last lines only, within the line and byte bounds', () => {
    const plain = fresh()
    for (let i = 0; i < 500; i++) feed(plain, `I (${i}) tag: line ${i} ${'z'.repeat(150)}\n`)
    const { lines } = plain.take(0)!
    expect(lines.length).toBeLessThanOrEqual(PLAIN_LINES)
    expect(lines.join('\n').length).toBeLessThanOrEqual(4096)
    expect(lines[lines.length - 1]).toContain('line 499')
  })

  // A round dial's panic as its console prints it (Xtensa), then the boot text that follows it (#6430).
  const PANIC = [
    "Guru Meditation Error: Core  0 panic'ed (LoadProhibited). Exception was unhandled.",
    'Core  0 register dump:',
    'PC      : 0x42012345  PS      : 0x00060e30  A0      : 0x82067890  A1      : 0x3fcabcd0',
    'EXCVADDR: 0x00000004  LBEG    : 0x400570e8  LEND    : 0x400570f3  LCOUNT  : 0x00000000',
    `Backtrace: ${Array.from({ length: 30 }, (_, i) => `0x420123${i + 10}:0x3fcabc${i + 10}`).join(' ')}`,
    'ELF file SHA256: 5d3f9c2a1',
    'Rebooting...',
  ]
  const boot = (lines: number) => ['ESP-ROM:esp32s3-20210327', 'rst:0xc (RTC_SW_CPU_RST),boot:0x8 (SPI_FAST_FLASH_BOOT)',
    ...Array.from({ length: lines }, (_, i) => `I (${i}) heap_init: boot line ${i}`)].join('\r\n') + '\r\n'

  it('keeps a panic whole, its registers and long backtrace too, when a full boot text follows (#6430)', () => {
    const plain = fresh()
    feed(plain, 'I (9) app: before\r\n' + PANIC.join('\r\n') + '\r\n' + boot(120))
    const { lines } = plain.take(0)!
    expect(lines.slice(0, PANIC.length)).toEqual(PANIC)
    expect(lines).toHaveLength(PANIC.length + PLAIN_LINES)
    expect(lines[lines.length - 1]).toBe('I (119) heap_init: boot line 119')
  })

  it('holds one panic, the newest, within its own bounds (#6430)', () => {
    const plain = fresh()
    feed(plain, PANIC.join('\n').replace('LoadProhibited', 'StoreProhibited') + '\n' + boot(120))
    feed(plain, PANIC.join('\n') + '\n' + boot(120))
    const twice = plain.take(0)!.lines
    expect(twice.filter((l) => l.startsWith('Guru'))).toEqual([PANIC[0]])
    // One that never ends: its start stays, and no more than its bounds.
    feed(plain, PANIC[0] + '\n' + `${PANIC[2]}\n`.repeat(500))
    const endless = plain.take(PLAIN_EVERY_MS)!.lines
    expect(endless[0]).toBe(PANIC[0])
    expect(endless.length).toBeLessThanOrEqual(CRASH_LINES + PLAIN_LINES)
    expect(endless.join('\n').length).toBeLessThanOrEqual(CRASH_BYTES + PLAIN_BYTES)
  })

  it('holds a panic whose first line came glued to a half-sent frame, and one after a panic that was cut off (#6430)', () => {
    const plain = fresh()
    feed(plain, Buffer.concat([Buffer.from([0xa5, 0x5a, 0x01, 0xff]), Buffer.from(PANIC.join('\r\n') + '\r\n' + boot(120))]))
    expect(plain.take(0)!.lines.slice(0, PANIC.length - 1)).toEqual(PANIC.slice(1))
    // Cut off after its message: its boot text ends it, and the next panic is held in its place.
    feed(plain, PANIC[0] + '\r\n' + Array.from({ length: 60 }, (_, i) => `I (${i}) boot: line ${i}\r\n`).join(''))
    feed(plain, PANIC.join('\r\n') + '\r\n' + boot(120))
    expect(plain.take(PLAIN_EVERY_MS)!.lines.slice(0, PANIC.length)).toEqual(PANIC)
  })

  it('takes only registers for a panic\'s other lines, and none outside one (#6430)', () => {
    const plain = fresh()
    feed(plain, PANIC[2] + '\n')
    expect(plain.take(0)).toBeNull()
    feed(plain, PANIC[0] + '\nPC      : meet me at noon\nsome words\n{"text":"PC : 0x42012345"}\n' + PANIC[2] + '\n')
    expect(plain.take(0)!.lines).toEqual([PANIC[0], PANIC[2]])
  })

  it('keeps a backtrace\'s addresses alone: no word after them, or in their place, however long the line (#6430)', () => {
    const plain = fresh()
    const frames = 'Backtrace: 0x42010203:0x3fcabc10 0x42010204:0x3fcabc20'
    feed(plain, `${frames} ${'secret words '.repeat(100)}"}\n`)
    feed(plain, 'Backtrace: secret words\n')
    feed(plain, `${frames} |<-CORRUPTED\n`)
    expect(plain.take(0)!.lines).toEqual([frames, `${frames} |<-CORRUPTED`])
  })

  it('keeps a Pro\'s registers by their names (#6430)', () => {
    const plain = fresh()
    const registers = 'S0/FP   : 0x4ff3c0a0  S1      : 0x00000001  A0      : 0x4ff3c0b4  A1      : 0x00000000'
    feed(plain, PANIC[0] + '\n' + registers + '\n')
    expect(plain.take(0)!.lines).toEqual([PANIC[0], registers])
  })

  it('gives a panic without waiting out the 10 minutes, never more than 6 tails an hour (#6430)', () => {
    const plain = fresh()
    feed(plain, 'I (1) app: plugged in\n')
    expect(plain.take(0)).not.toBeNull()
    let given = 1
    for (let t = 60_000; t < 60 * 60_000; t += 60_000) {
      feed(plain, PANIC.join('\n') + '\n')
      if (plain.take(t)) given++
      if (t === 60_000) expect(given).toBe(2)
    }
    expect(given).toBe(PLAIN_PER_HOUR)
  })

  it('gives a tail at most once in 10 minutes and 6 times an hour, and counts the ones held back', () => {
    const plain = fresh()
    const hour = 60 * 60_000
    const takes: number[] = []
    let held = 0
    for (let t = 0; t < 2 * hour; t += 60_000) {
      feed(plain, `E (${t}) boot: loop\n`)
      const tail = plain.take(t)
      if (tail) { takes.push(t); held += tail.held }
    }
    expect(PLAIN_EVERY_MS).toBe(10 * 60_000)
    for (let i = 1; i < takes.length; i++) expect(takes[i] - takes[i - 1]).toBeGreaterThanOrEqual(PLAIN_EVERY_MS)
    for (const t of takes) expect(takes.filter((u) => u > t - hour && u <= t).length).toBeLessThanOrEqual(PLAIN_PER_HOUR)
    expect(takes.length).toBe(12)
    // A tail every 10 minutes: the 9 minutes between two were held back, and each is counted on the next tail.
    expect(held).toBe(11 * 9)
  })

  it('gives nothing when no line was kept since the last tail', () => {
    const plain = fresh()
    expect(plain.take(0)).toBeNull()
    feed(plain, 'just words\n')
    expect(plain.take(0)).toBeNull()
    feed(plain, 'I (1) t: one\n')
    expect(plain.take(0)!.lines).toEqual(['I (1) t: one'])
    expect(plain.take(PLAIN_EVERY_MS)).toBeNull()
  })

  it('ends the line under way when the port goes, so its last line is not lost', () => {
    const plain = fresh()
    feed(plain, 'I (5) boot: last line with no break')
    expect(plain.take(0)).toBeNull()
    plain.flush()
    expect(plain.take(0)!.lines).toEqual(['I (5) boot: last line with no break'])
  })

  it('drops a whole line with any byte past ASCII: a broken frame\'s words between two Vietnamese letters never pass (#5469 review)', () => {
    const plain = fresh()
    feed(plain, Buffer.from('{"text":"\u1eeb I (1) x: m\u00e3 pin 4821 r\u1ed3i"}\n', 'utf8'))
    feed(plain, Buffer.concat([Buffer.from([0xa5, 0x5a, 0x01]), Buffer.from('mode: secret words here\n')]))
    feed(plain, 'I (2) ok: kept\n')
    expect(plain.take(0)!.lines).toEqual(['I (2) ok: kept'])
  })

  it('ends a line at a line break right after ESC', () => {
    const plain = fresh()
    feed(plain, 'I (1) a: one\x1b\nI (2) b: two\n')
    expect(plain.take(0)!.lines).toEqual(['I (1) a: one', 'I (2) b: two'])
  })

  it('redacts URLs, relative paths and ids too, and keeps ratios and the image\'s SHA256', () => {
    const plain = fresh()
    feed(plain, 'I (1) net: fetch https://h.example/a?code=abc123 then src/app/main.ts\n')
    feed(plain, 'I (2) agent: 1b2c3d4e-0000-4000-8000-000000000001 by user:pass@host\n')
    feed(plain, 'I (3) pro: alive heap=360671/270336 psram=8386508/8388608\n')
    feed(plain, 'ELF file SHA256: 5d3f9c2a1b0e8d7c6b5a49382716f5e4d3c2b1a09f8e7d6c5b4a3928170f6e5d\n')
    expect(plain.take(0)!.lines).toEqual([
      'I (1) net: fetch <url> then <path>',
      'I (2) agent: <id> by <email>',
      'I (3) pro: alive heap=360671/270336 psram=8386508/8388608',
      'ELF file SHA256: 5d3f9c2a1b0e8d7c6b5a49382716f5e4d3c2b1a09f8e7d6c5b4a3928170f6e5d',
    ])
  })

  it('keeps the long all-letter names a boot loop needs: a ROM reset reason, a tag, an assert\'s function', () => {
    const plain = fresh()
    feed(plain, 'rst:0xf (RTCWDT_BROWN_OUT_RESET),boot:0x8 (SPI_FAST_FLASH_BOOT)\n')
    feed(plain, 'E (1) esp_websocket_client: closed\n')
    feed(plain, 'assert failed: vTaskPriorityDisinheritAfterTimeout tasks.c:5097\n')
    expect(plain.take(0)!.lines).toEqual([
      'rst:0xf (RTCWDT_BROWN_OUT_RESET),boot:0x8 (SPI_FAST_FLASH_BOOT)',
      'E (1) esp_websocket_client: closed',
      'assert failed: vTaskPriorityDisinheritAfterTimeout tasks.c:5097',
    ])
  })

  it('counts the tails held back per dial, across its sessions', () => {
    const first = new DialPlainText('dial-held')
    feed(first, 'E (1) boot: loop\n')
    expect(first.take(5_000_000)).not.toBeNull()
    feed(first, 'E (2) boot: loop\n')
    expect(first.take(5_000_000 + 60_000)).toBeNull()
    const second = new DialPlainText('dial-held')
    feed(second, 'E (3) boot: loop\n')
    expect(second.take(5_000_000 + 120_000)).toBeNull()
    expect(second.take(5_000_000 + PLAIN_EVERY_MS)!.held).toBe(2)
  })

  it('keeps its cap per device across sessions: a new one for the same dial waits out the last tail', () => {
    const first = new DialPlainText('dial-a-cap')
    feed(first, 'E (1) boot: loop\n')
    expect(first.take(1_000_000)).not.toBeNull()
    const second = new DialPlainText('dial-a-cap')   // the fleet made a new session for the same dial
    feed(second, 'E (2) boot: loop\n')
    expect(second.take(1_000_000 + 60_000)).toBeNull()
    const other = new DialPlainText('dial-b-cap')
    feed(other, 'E (3) boot: loop\n')
    expect(other.take(1_000_000 + 60_000)).not.toBeNull()
  })

  it('counts the lines kept since it was last asked', () => {
    const plain = fresh()
    feed(plain, 'I (1) t: a\nI (2) t: b\nwords\n')
    expect(plain.keptSince()).toBe(2)
    expect(plain.keptSince()).toBe(0)
  })
})

describe('the start of what a port that is no dial sent (#5905)', () => {
  const head = (text: string, more = false) => plainHead(Buffer.from(text, 'latin1'), more)

  it('shows printable ASCII as itself and every control byte escaped, a backslash doubled', () => {
    expect(head('rst:0x1 a\\b\t\x7f\x00\x01\r\n')).toBe('rst:0x1 a\\\\b\\x09\\x7f\\x00\\x01\\r\\n')
  })

  it('redacts as the plain lines are, never across an escaped byte', () => {
    expect(head('W (9) fw: dev@example.com C:\\esp\\x.c\x00rest ghp_AbCdEfGhIjKlMnOpQrStUvWxYz0123\r\n'))
      .toBe('W (9) fw: <email> <path>\\x00rest <token>\\r\\n')
  })

  it('gives a line with a frame\'s JSON in it as <text>: a person\'s words can be there', () => {
    expect(head('rst:0x1\r\n\x01\x02{"text":"h\xc3\xa9llo SECRET words"}\r\nrst:0x2')).toBe('rst:0x1\\r\\n<text>\\r\\nrst:0x2')
  })

  it('keeps the build\'s hash, as the plain lines do', () => {
    const hash = `ELF file SHA256: ${'0123456789abcdef'.repeat(4)}`
    expect(head(`${hash}\r\n`)).toBe(`${hash}\\r\\n`)
  })

  it('shows only lines that start as a device\'s own, as the plain lines: any other is <text>', () => {
    // The port opened in the middle of a frame's words; a board of someone's own printing its secrets.
    expect(head('of a long reply, words of a person\r\nrst:0x1\r\nWiFi: MyHome pass hunter2\r\n')).toBe('<text>\\r\\nrst:0x1\\r\\n<text>\\r\\n')
    // A CR ends a line as an LF does, as for the plain lines: what follows it is judged on its own.
    expect(head('rst:0x1\rWiFi: MyHome pass hunter2\r\n')).toBe('rst:0x1\\r<text>\\r\\n')
    // A letter past ASCII spoils its line, as for the plain lines: the ASCII beside it is a person's words.
    expect(head('I (5) x: jos\xc3\xa9@example.com\r\n')).toBe('<text>\\r\\n')
    // A device's line with a frame's JSON in it.
    expect(head('I (5) x: "secret"\r\n')).toBe('<text>\\r\\n')
    // A colour code, or a reset's stray bytes (a few), before the line; more than a few are someone's words.
    expect(head('\xe4\xbd\xa0\xe5\xa5\xbdrst:0x1\r\n')).toBe('<text>\\r\\n')
    expect(head('\x1b[0;32mI (5) boot: up\x1b[0m\r\n')).toBe('\\x1b[0;32mI (5) boot: up\\x1b[0m\\r\\n')
    expect(head('\x00\xffESP-ROM:esp32s3-20210327\r\n\nrst:0x1')).toBe('\\x00\\xffESP-ROM:esp32s3-20210327\\r\\n\\nrst:0x1')
  })

  it('drops the word under way where it was cut short: a token or an address cut is too short for its pattern', () => {
    expect(head('E (1) x: owner dev@exa', true)).toBe('E (1) x: owner <cut>')
    expect(head('E (1) x: t ghp_AbCd0123', true)).toBe('E (1) x: t <cut>')
    expect(head('E (1) x: ok\r\nghp_Ab', true)).toBe('E (1) x: ok\\r\\n<cut>')
    expect(head('ghp_AbCd0123', true)).toBe('<cut>')
  })

  it('is given once a port, for at most HEAD_PORTS ports in a process', async () => {
    vi.resetModules()
    const { headOnce } = await import('./dialPlainText.js')
    expect(headOnce('usb-a')).toBe(true)
    expect(headOnce('usb-a')).toBe(false)
    for (let i = 1; i < HEAD_PORTS; i++) expect(headOnce(`usb-${i}`)).toBe(true)
    expect(headOnce('usb-one-too-many')).toBe(false)
  })
})
