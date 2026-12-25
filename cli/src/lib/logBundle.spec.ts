import { REMOVALS_FILE } from './signOut.js'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LARGE_INO, NEAR_INO, withIno } from '../testing/largeFileId.js'
import { readZip } from '../testing/readZip.js'
import { blankPersonal, buildLogBundle, bundleFileName } from './logBundle.js'
import { redactSecretsInText } from './redactSecrets.js'
import { crc32, writeZip } from './zipWriter.js'

// Lets a test change the logs folders right after the bundler lists a folder or checks a file, as another process could,
// or give the checked and the opened file ids of its own (`ids`), as NTFS gives above 2^53.
const race = vi.hoisted(() => ({
  afterList: (_dir: string) => {}, afterCheck: (_path: string) => {}, ids: {} as { lstat?: bigint; fstat?: bigint },
}))
vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>()
  return {
    ...fs,
    readdirSync: (...args: Parameters<typeof fs.readdirSync>) => { const listed = fs.readdirSync(...args); race.afterList(String(args[0])); return listed },
    lstatSync: (...args: Parameters<typeof fs.lstatSync>) => {
      const stats = fs.lstatSync(...args)
      race.afterCheck(String(args[0]))
      return stats && race.ids.lstat !== undefined ? withIno(stats, race.ids.lstat) : stats
    },
    fstatSync: (...args: Parameters<typeof fs.fstatSync>) => {
      const stats = fs.fstatSync(...args)
      return race.ids.fstat !== undefined ? withIno(stats, race.ids.fstat) : stats
    },
  }
})
afterEach(() => { race.afterList = () => {}; race.afterCheck = () => {}; race.ids = {}; vi.unstubAllEnvs() })

describe('zipWriter', () => {
  it('round-trips deflated and stored entries', () => {
    const text = Buffer.from('hello hello hello hello hello hello\n'.repeat(50))
    const noise = Buffer.from(Array.from({ length: 300 }, (_, i) => (i * 7919) % 256))
    const zip = writeZip([{ name: 'a/text.log', data: text }, { name: 'noise.bin', data: noise }])
    const files = readZip(zip)
    expect(files.get('a/text.log')?.equals(text)).toBe(true)
    expect(files.get('noise.bin')?.equals(noise)).toBe(true)
    expect(zip.length).toBeLessThan(text.length) // the repeated text really was compressed
  })

  it('computes the standard CRC-32', () => {
    expect(crc32(Buffer.from('123456789'))).toBe(0xcbf43926)
  })
})

describe('buildLogBundle', () => {
  // The fourth review of #4221: the removals kept apart from harness.log (signOut.ts) are what to read when a person was signed
  // out without knowing why, and the bundle a person sends left them out.
  it('takes the sign-in removals kept apart, whole and redacted', () => {
    const root = mkdtempSync(join(tmpdir(), 'bundle-'))
    const logs = join(root, 'logs'), data = join(root, 'data')
    mkdirSync(logs); mkdirSync(data)
    writeFileSync(join(data, REMOVALS_FILE), '2026-11-12 04:58:09.000 [auth] sign-in removed · reason=token=abcdefgh12345 · pid=2 (x)\n')
    const { zip, included } = buildLogBundle({ logsDir: logs, dataDir: data, now: new Date(2026, 10, 12), version: '0.6.50', home: '/Users/nobody', redact: redactSecretsInText })
    const files = readZip(zip)
    expect(files.get(REMOVALS_FILE)?.toString()).toBe('2026-11-12 04:58:09.000 [auth] sign-in removed · reason=token=<redacted> · pid=2 (x)\n')
    expect(included).toContain(REMOVALS_FILE)
  })

  it('takes the last week of dated logs, the daemon log tail, and redacts', () => {
    const root = mkdtempSync(join(tmpdir(), 'bundle-'))
    const logs = join(root, 'logs'), data = join(root, 'data')
    mkdirSync(logs); mkdirSync(data)
    const now = new Date(2026, 8, 15, 10, 30)
    writeFileSync(join(logs, 'dial-20260915.log'), 'I (1) touch: press\nsession_token: abcdefgh12345\n')
    writeFileSync(join(logs, 'app-20260910.log'), 'in window\n')
    writeFileSync(join(logs, 'app-20260908.log'), 'too old\n')
    writeFileSync(join(logs, 'cli-20260915.log'), 'Bearer abcdefghijklmnop\n')
    writeFileSync(join(logs, 'unrelated.txt'), 'no\n')
    writeFileSync(join(data, 'harness.log'), 'x'.repeat(100) + '\n2026-09-15 10:29:00.000 THE END\n')
    const { zip, included } = buildLogBundle({
      logsDir: logs, dataDir: data, now, version: '0.2.21', home: '/Users/nobody', redact: redactSecretsInText,
      harnessLogTailBytes: 32, notes: ['app: 1.1.22'],
    })
    const files = readZip(zip)
    expect([...files.keys()]).toEqual(['README.txt', 'logs/app-20260910.log', 'logs/cli-20260915.log', 'logs/dial-20260915.log', 'harness.log'])
    expect(files.get('logs/dial-20260915.log')?.toString()).toBe('I (1) touch: press\nsession_token: <redacted>\n')
    expect(files.get('logs/cli-20260915.log')?.toString()).toBe('Bearer <redacted>\n')
    expect(files.get('harness.log')?.toString()).toBe('2026-09-15 10:29:00.000 THE END\n')
    expect(files.get('README.txt')?.toString()).toContain('app: 1.1.22')
    expect(included).toContain('dial-20260915.log')
    expect(bundleFileName(now)).toBe('harness-logs-20260915-1030.zip')
  })

  it('takes each device\'s own dial logs from its usb-<serial> folder, redacted, within the same week', () => {
    // The fleet writes one folder per device (cableFleet.ts); a bundle without them left out the Pro's own
    // console on 20-26 Oct, the one log that says whether it rebooted.
    const root = mkdtempSync(join(tmpdir(), 'bundle-'))
    const logs = join(root, 'logs'), pro = join(logs, 'usb-E8-F6-0A-E7-63-7D'), other = join(logs, 'notes')
    mkdirSync(pro, { recursive: true }); mkdirSync(other)
    writeFileSync(join(pro, 'dial-20260915.log'), '[daemon] dial E8 on fw 0.1.13 board pro\nsession_token: abcdefgh12345\n')
    writeFileSync(join(pro, 'dial-20260901.log'), 'too old\n')
    writeFileSync(join(pro, 'notes.txt'), 'no\n')
    writeFileSync(join(other, 'dial-20260915.log'), 'not a device folder\n')
    const { zip, included } = buildLogBundle({ logsDir: logs, dataDir: root, now: new Date(2026, 8, 15, 10, 30), version: '0', home: '/Users/nobody', redact: redactSecretsInText })
    const files = readZip(zip)
    expect([...files.keys()]).toEqual(['README.txt', 'logs/usb-E8-F6-0A-E7-63-7D/dial-20260915.log'])
    expect(files.get('logs/usb-E8-F6-0A-E7-63-7D/dial-20260915.log')?.toString()).toBe('[daemon] dial E8 on fw 0.1.13 board pro\nsession_token: <redacted>\n')
    expect(included).toEqual(['usb-E8-F6-0A-E7-63-7D/dial-20260915.log'])
  })

  it('caps the devices\' dial logs, newest first, so a desk of devices cannot make the bundle huge', () => {
    const root = mkdtempSync(join(tmpdir(), 'bundle-'))
    const logs = join(root, 'logs'), a = join(logs, 'usb-AA'), b = join(logs, 'usb-BB')
    mkdirSync(a, { recursive: true }); mkdirSync(b)
    writeFileSync(join(a, 'dial-20260915.log'), 'a'.repeat(40))
    writeFileSync(join(b, 'dial-20260914.log'), 'b'.repeat(40))
    writeFileSync(join(a, 'dial-20260913.log'), 'c'.repeat(40))
    writeFileSync(join(logs, 'app-20260913.log'), 'the app log is not capped\n')
    const { zip, included } = buildLogBundle({ logsDir: logs, dataDir: root, now: new Date(2026, 8, 15, 10, 30), version: '0', home: '/Users/nobody', redact: (t) => t, deviceLogCapBytes: 100 })
    expect([...readZip(zip).keys()]).toEqual(['README.txt', 'logs/app-20260913.log', 'logs/usb-AA/dial-20260915.log', 'logs/usb-BB/dial-20260914.log'])
    expect(included).toContain('usb-AA/dial-20260913.log (left out to keep the bundle small)')
  })

  it('keeps every device\'s newest day, as its tail when that day alone is over the cap, then older days while there is room', () => {
    // The reviewer's case: dialLog caps a day at 20 MB and then writes one more line, so a newest day can be 20 MB + 90 B.
    // Counting whole files left that day out, and every older day after it.
    const root = mkdtempSync(join(tmpdir(), 'bundle-'))
    const logs = join(root, 'logs'), big = join(logs, 'usb-AA'), small = join(logs, 'usb-BB')
    mkdirSync(big, { recursive: true }); mkdirSync(small)
    const cap = 20 * 1024 * 1024
    writeFileSync(join(big, 'dial-20260915.log'), ('x'.repeat(1023) + '\n').repeat(cap / 1024) + 'y'.repeat(89) + '\n')
    writeFileSync(join(big, 'dial-20260914.log'), 'o'.repeat(1024))
    writeFileSync(join(small, 'dial-20260913.log'), 'the other device\n')
    const { zip, included } = buildLogBundle({ logsDir: logs, dataDir: root, now: new Date(2026, 8, 15, 10, 30), version: '0', home: '/Users/nobody', redact: (t) => t })
    const files = readZip(zip)
    expect([...files.keys()]).toEqual(['README.txt', 'logs/usb-AA/dial-20260915.log', 'logs/usb-BB/dial-20260913.log'])
    const newest = files.get('logs/usb-AA/dial-20260915.log')!
    // Its last cap - 17 bytes, less the rest of the line the cut lands in.
    expect(newest.length).toBe(cap - 17 - 917)
    expect(newest.toString().endsWith('y'.repeat(89) + '\n')).toBe(true)
    expect(files.get('logs/usb-BB/dial-20260913.log')?.toString()).toBe('the other device\n')
    expect(included).toEqual(expect.arrayContaining([
      `usb-AA/dial-20260915.log (last ${Math.round((cap - 17 - 917) / 1024)} KB)`,
      'usb-AA/dial-20260914.log (left out to keep the bundle small)',
    ]))
  })

  it('drops the line a tail\'s cut lands in, so no part of a token or the home is left unblanked', () => {
    // Cut mid-line, a token or a home loses its start, and with it what the blanking knows it by.
    const root = mkdtempSync(join(tmpdir(), 'bundle-'))
    const logs = join(root, 'logs'), data = join(root, 'data')
    mkdirSync(join(logs, 'usb-AA'), { recursive: true }); mkdirSync(data)
    writeFileSync(join(data, 'harness.log'), 'Bearer abcdefghijklmnop\n2026-09-15 10:29:00.000 the daemon\n')
    writeFileSync(join(logs, 'usb-AA', 'dial-20260915.log'), 'in /Users/somebody/project\nthe dial\n')
    const { zip } = buildLogBundle({
      logsDir: logs, dataDir: data, now: new Date(2026, 8, 15, 10, 30), version: '0', home: '/Users/somebody', redact: redactSecretsInText,
      harnessLogTailBytes: '2026-09-15 10:29:00.000 the daemon\n'.length + 8, deviceLogCapBytes: 'the dial\n'.length + 'mebody/project\n'.length,
    })
    const files = readZip(zip)
    expect(files.get('harness.log')?.toString()).toBe('2026-09-15 10:29:00.000 the daemon\n')
    expect(files.get('logs/usb-AA/dial-20260915.log')?.toString()).toBe('the dial\n')
  })

  it('a tail with no line break in it keeps nothing', () => {
    const root = mkdtempSync(join(tmpdir(), 'bundle-'))
    writeFileSync(join(root, 'harness.log'), 'Bearer abcdefghijklmnop')
    const { zip, included } = buildLogBundle({ logsDir: root, dataDir: root, version: '0', home: '/Users/nobody', redact: redactSecretsInText, harnessLogTailBytes: 8 })
    expect(readZip(zip).get('harness.log')?.toString()).toBe('')
    expect(included).toEqual(['harness.log (last 0 KB)'])
  })

  it('still produces a bundle with a README when there is nothing to include', () => {
    const root = mkdtempSync(join(tmpdir(), 'bundle-'))
    const { zip, included } = buildLogBundle({ logsDir: join(root, 'none'), dataDir: root, version: '0', home: '/Users/nobody', redact: (s) => s })
    expect(included).toEqual([])
    expect(readZip(zip).get('README.txt')?.toString()).toContain('nothing')
  })

  it('takes the menu-bar app\'s log in the window, and nothing else of its folder', () => {
    // The app's folder also holds its state, and whatever else lands there: only its own dated log is read.
    const root = mkdtempSync(join(tmpdir(), 'bundle-'))
    const app = join(root, 'app')
    mkdirSync(join(app, 'app-20260914.log'), { recursive: true })
    for (const name of ['app-20260915.log', 'app-20260901.log', 'cli-20260915.log', 'app-20260915.log.bak', 'state.json']) writeFileSync(join(app, name), `${name}\n`)
    writeFileSync(join(root, 'elsewhere'), 'NEVER-IN-THE-BUNDLE\n')
    symlinkSync(join(root, 'elsewhere'), join(app, 'app-20260913.log'))
    const none = join(root, 'none')
    const { zip, included } = buildLogBundle({ logsDir: none, dataDir: none, deviceAppLogsDir: app, now: new Date(2026, 8, 15, 10, 30), version: '0', home: '/Users/nobody', redact: (t) => t })
    const files = readZip(zip)
    expect([...files.keys()]).toEqual(['README.txt', 'logs/harness-device/app-20260915.log'])
    expect(files.get('logs/harness-device/app-20260915.log')?.toString()).toBe('app-20260915.log\n')
    expect(included).toEqual(['harness-device/app-20260915.log'])
  })

  it('a missing app log folder includes nothing', () => {
    const root = mkdtempSync(join(tmpdir(), 'bundle-'))
    const { zip, included } = buildLogBundle({ logsDir: root, dataDir: root, deviceAppLogsDir: join(root, 'missing'), now: new Date(2026, 8, 15, 10, 30), version: '0', home: '/Users/nobody', redact: (t) => t })
    expect([...readZip(zip).keys()]).toEqual(['README.txt'])
    expect(included).toEqual([])
  })

  it('blanks a token, an email and the home in every text file', () => {
    const root = mkdtempSync(join(tmpdir(), 'bundle-'))
    const logs = join(root, 'logs'), data = join(root, 'data'), app = join(root, 'app')
    mkdirSync(join(logs, 'usb-AA'), { recursive: true }); mkdirSync(data); mkdirSync(app)
    const line = '2026-09-15 10:29:00.000 Bearer abcdefghijklmnop for person@example.com in /Users/somebody/project/src\n'
    for (const path of [join(logs, 'cli-20260915.log'), join(logs, 'usb-AA', 'dial-20260915.log'), join(data, 'harness.log'), join(data, REMOVALS_FILE), join(app, 'app-20260915.log')]) writeFileSync(path, line)
    const { zip } = buildLogBundle({
      logsDir: logs, dataDir: data, deviceAppLogsDir: app, status: line, now: new Date(2026, 8, 15, 10, 30), version: '0',
      home: '/Users/somebody', redact: redactSecretsInText,
    })
    const files = readZip(zip)
    const names = ['logs/cli-20260915.log', 'logs/usb-AA/dial-20260915.log', 'harness.log', REMOVALS_FILE, 'logs/harness-device/app-20260915.log', 'status.txt']
    expect(Object.fromEntries(names.map((name) => [name, files.get(name)?.toString()])))
      .toEqual(Object.fromEntries(names.map((name) => [name, '2026-09-15 10:29:00.000 Bearer <redacted> for <email> in ~/project/src\n'])))
  })

  it('the home is blanked as a whole folder', () => {
    // Another person's folder that begins with the same name is not the home: blanking it would hide whose it is.
    expect(blankPersonal('/Users/al/x /Users/alice/y /Users/al. /Users/al', '/Users/al')).toBe('~/x /Users/alice/y ~. ~')
    expect(blankPersonal('/Users/al/x', '/Users/al/')).toBe('~/x')
    // A Windows home in a JSON log line has each `\` doubled.
    expect(blankPersonal('{"cwd":"C:\\\\Users\\\\al\\\\repo"} C:\\Users\\al\\x', 'C:\\Users\\al')).toBe('{"cwd":"~\\\\repo"} ~\\x')
    // A root holds every path: it is no one's home.
    for (const home of ['', '/', 'C:\\']) expect(blankPersonal('cd / && ls /Users/al C:\\x', home)).toBe('cd / && ls /Users/al C:\\x')
  })

  it('a long line with no address does not stall the blanking', () => {
    // A rule that tries every start of a long run (base64, hex) against its end took 20 s on 100 KB: an export with
    // such a line would outlast the 30 s the desktop app waits for it.
    const line = 'A'.repeat(100_000)
    const started = performance.now()
    expect(blankPersonal(`${line} person@example.com`, '/Users/al')).toBe(`${line} <email>`)
    expect(performance.now() - started).toBeLessThan(2_000)
  })

  it('a day of long runs is blanked in a moment', () => {
    // A device's day is up to 20 MB (dialLog.ts). With the email rule tried at each start of a run of hex or base64,
    // 64 characters a start, 20 MB took 4.4 s on an M-series Mac: with the status commands' 10 s, near the 30 s the
    // desktop app waits.
    const run = 'x'.repeat(20 * 1024 * 1024)
    const started = performance.now()
    const blanked = blankPersonal(`${run} person@example.com`, '/Users/al')
    expect(performance.now() - started).toBeLessThan(2_000)
    expect(blanked.length).toBe(run.length + ' <email>'.length)
    expect(blanked.endsWith('x <email>')).toBe(true)
  })

  it('a day of long runs that hold an @ is blanked in a moment', () => {
    // Each start of a run tried against the rule costs its 64 characters of local part, and each of the 64 starts
    // before an `@` its whole domain: 20 MB took 4.4 s and 9.3 s.
    const mb20 = 20 * 1024 * 1024
    for (const text of ['x'.repeat(mb20) + '@', 'a'.repeat(64) + '@' + 'b'.repeat(mb20)]) {
      const started = performance.now()
      expect(blankPersonal(text, '/Users/al')).toBe(text)
      expect(performance.now() - started).toBeLessThan(2_000)
    }
  })

  it('blanks what the menu-bar app\'s email rule matches, its local part held to 64 characters', () => {
    const rule = /[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g
    const pieces = ['@', '.', 'com', 'a', 'Z', '0', '_', '%', '+', '-', ' ', '<', '>', '"', '/', ':', 'é', '😀', '\n', 'x'.repeat(70)]
    let seed = 1
    const random = (n: number) => { seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31; return seed % n }
    for (let i = 0; i < 50_000; i++) {
      const text = Array.from({ length: 1 + random(40) }, () => pieces[random(pieces.length)]).join('')
      expect(blankPersonal(text, '/Users/al'), JSON.stringify(text)).toBe(text.replace(rule, '<email>'))
    }
    expect(blankPersonal('<a.b+tag@sub.example.co.uk> "x@y.io",z@w.org a@b.coc@d.com', '/Users/al'))
      .toBe('<<email>> "<email>",<email> <email>@d.com')
  })

  it('never includes a transcript, a sign-in file or a project file placed beside the logs', () => {
    const root = mkdtempSync(join(tmpdir(), 'bundle-'))
    const logs = join(root, 'logs'), device = join(logs, 'usb-AA'), data = join(root, 'data'), app = join(root, 'app')
    for (const dir of [device, data, app]) mkdirSync(dir, { recursive: true })
    for (const dir of [logs, device, data, app]) {
      for (const name of ['session.jsonl', 'auth.json', 'main.ts', 'notes.md']) writeFileSync(join(dir, name), 'NEVER-IN-THE-BUNDLE\n')
    }
    writeFileSync(join(logs, 'app-20260915.log'), 'the desktop app\n')
    writeFileSync(join(device, 'dial-20260915.log'), 'the dial\n')
    writeFileSync(join(data, 'harness.log'), 'the daemon\n')
    writeFileSync(join(app, 'app-20260915.log'), 'the menu-bar app\n')
    const { zip } = buildLogBundle({ logsDir: logs, dataDir: data, deviceAppLogsDir: app, now: new Date(2026, 8, 15, 10, 30), version: '0', home: '/Users/nobody', redact: (t) => t })
    const files = readZip(zip)
    expect([...files.keys()]).toEqual(['README.txt', 'logs/app-20260915.log', 'logs/usb-AA/dial-20260915.log', 'logs/harness-device/app-20260915.log', 'harness.log'])
    expect([...files].filter(([, bytes]) => bytes.includes('NEVER-IN-THE-BUNDLE')).map(([name]) => name)).toEqual([])
  })

  it('never follows a link from the logs folders to a file outside them', () => {
    // Only the folders' own files are read: a link named like a log could point at any file of the person's.
    const root = mkdtempSync(join(tmpdir(), 'bundle-'))
    const logs = join(root, 'logs'), device = join(logs, 'usb-AA'), data = join(root, 'data'), outside = join(root, 'outside')
    for (const dir of [device, data, outside]) mkdirSync(dir, { recursive: true })
    writeFileSync(join(root, 'elsewhere'), 'NEVER-IN-THE-BUNDLE\n')
    writeFileSync(join(outside, 'dial-20260915.log'), 'NEVER-IN-THE-BUNDLE\n')
    writeFileSync(join(logs, 'app-20260915.log'), 'the desktop app\n')
    symlinkSync(join(root, 'elsewhere'), join(logs, 'cli-20260915.log'))
    symlinkSync(join(root, 'elsewhere'), join(device, 'dial-20260915.log'))
    symlinkSync(outside, join(logs, 'usb-BB'))
    symlinkSync(join(root, 'elsewhere'), join(data, 'harness.log'))
    symlinkSync(join(root, 'elsewhere'), join(data, REMOVALS_FILE))
    const { zip } = buildLogBundle({ logsDir: logs, dataDir: data, now: new Date(2026, 8, 15, 10, 30), version: '0', home: '/Users/nobody', redact: (t) => t })
    const files = readZip(zip)
    expect([...files.keys()]).toEqual(['README.txt', 'logs/app-20260915.log'])
    expect([...files].filter(([, bytes]) => bytes.includes('NEVER-IN-THE-BUNDLE')).map(([name]) => name)).toEqual([])
  })

  it('never follows a log swapped for a link after it was listed or checked', () => {
    // A file that is a log when listed or checked, and a link by the time it is read, must not pull its target in.
    const root = mkdtempSync(join(tmpdir(), 'bundle-'))
    const logs = join(root, 'logs'), device = join(logs, 'usb-AA'), data = join(root, 'data'), app = join(root, 'app')
    for (const dir of [device, data, app]) mkdirSync(dir, { recursive: true })
    const elsewhere = join(root, 'elsewhere')
    writeFileSync(elsewhere, 'NEVER-IN-THE-BUNDLE\n'.repeat(100))
    const listed = new Map([[logs, join(logs, 'cli-20260915.log')], [app, join(app, 'app-20260915.log')]])
    const checked = [join(data, 'harness.log'), join(data, REMOVALS_FILE), join(device, 'dial-20260915.log')]
    for (const path of [...listed.values(), ...checked]) writeFileSync(path, 'a log\n'.repeat(100))
    const toLink = (path: string) => { rmSync(path); symlinkSync(elsewhere, path) }
    race.afterList = (dir) => { const path = listed.get(dir); if (path) toLink(path) }
    race.afterCheck = (path) => { if (checked.includes(path)) toLink(path) }
    const { zip } = buildLogBundle({
      logsDir: logs, dataDir: data, deviceAppLogsDir: app, now: new Date(2026, 8, 15, 10, 30), version: '0', home: '/Users/nobody',
      redact: (t) => t, harnessLogTailBytes: 64, deviceLogCapBytes: 64,
    })
    const files = readZip(zip)
    expect([...files].filter(([, bytes]) => bytes.includes('NEVER-IN-THE-BUNDLE')).map(([name]) => name)).toEqual([])
  })

  it('leaves out a log whose opened file is not the one checked, though the ids round alike (#5007)', () => {
    const root = mkdtempSync(join(tmpdir(), 'bundle-')), data = join(root, 'data')
    mkdirSync(data); writeFileSync(join(data, 'harness.log'), 'a log\n')
    race.ids = { lstat: LARGE_INO, fstat: NEAR_INO }
    const { included } = buildLogBundle({ logsDir: join(root, 'logs'), dataDir: data, version: '0',
      home: '/Users/nobody', redact: (t) => t })
    expect(included.filter((name) => name.startsWith('harness.log'))).toEqual([])
  })

  it('status.txt holds what it is given, blanked, right after the README', () => {
    const root = mkdtempSync(join(tmpdir(), 'bundle-'))
    writeFileSync(join(root, 'app-20260915.log'), 'the desktop app\n')
    const opts = { logsDir: root, dataDir: root, now: new Date(2026, 8, 15, 10, 30), version: '0', home: '/Users/somebody', redact: redactSecretsInText }
    const { zip, included } = buildLogBundle({ ...opts, status: '$ harness status\nsigned in as person@example.com at /Users/somebody/.harness\n' })
    const files = readZip(zip)
    expect([...files.keys()]).toEqual(['README.txt', 'status.txt', 'logs/app-20260915.log'])
    expect(files.get('status.txt')?.toString()).toBe('$ harness status\nsigned in as <email> at ~/.harness\n')
    expect(included).toEqual(['status.txt', 'app-20260915.log'])
    expect([...readZip(buildLogBundle(opts).zip).keys()]).toEqual(['README.txt', 'logs/app-20260915.log'])
  })

  it('the README lists the notes given to it and says what is blanked and never included', () => {
    const root = mkdtempSync(join(tmpdir(), 'bundle-'))
    const { zip } = buildLogBundle({
      logsDir: root, dataDir: root, version: '0', home: '/Users/somebody', redact: (t) => t,
      notes: ['node: v24.22.2', 'Harness Device: 0.1.0', 'cwd: /Users/somebody/work'],
    })
    const readme = readZip(zip).get('README.txt')!.toString()
    expect(readme).toContain('\nnode: v24.22.2\nHarness Device: 0.1.0\ncwd: ~/work\n')
    expect(readme).toContain([
      'Blanked before writing: secrets (tokens, keys, passwords, signed URLs), email addresses (<email>) and the home folder (~).',
      'Never included: conversations and transcripts, prompts, voice, tokens, keys, passwords and sign-in files, any process\'s environment, project files.',
      'status.txt: what `harness status` and `harness device claude|codex|vscode|cursor status --json` printed.',
      'logs/harness-device/: the Harness menu-bar app\'s own log.',
      'The dial\'s firmware version is in harness.log: the `fw` on the `cable: dial … on fw …` line of each dial greeting.',
      'dial-*.log: the dial\'s own console',
    ].join('\n'))
  })
})

// Before 0.7.98 a sign-out line held whole command lines: an export says each process by its program, as new lines do.
describe('the sign-out lines of earlier versions', () => {
  const AT = '2026-11-20 04:58:09.000'
  const HEAD = `${AT} [auth] sign-in removed · reason=logout · asked=terminal`
  const OLD = `${HEAD} · pid=4 (node cli.js logout) · parent=3 (tool --fig plum pear) · above=2 (-zsh)`
  const SHORT = `${HEAD} · pid=4 (node cli.js) · parent=3 (tool) · above=2 (-zsh)`
  const NEXT = '2026-11-20 04:58:10.000 [backend] connected\n'

  /** What an export says of [name] in the data folder when it holds [text]; the file itself stays as it is. */
  const exported = (text: string, { name = 'harness.log', tail, home = '/Users/nobody' }: { name?: string; tail?: number; home?: string } = {}): string => {
    const root = mkdtempSync(join(tmpdir(), 'bundle-'))
    writeFileSync(join(root, name), text)
    const { zip } = buildLogBundle({ logsDir: join(root, 'none'), dataDir: root, version: '0', home, redact: redactSecretsInText, harnessLogTailBytes: tail })
    expect(readFileSync(join(root, name), 'utf8')).toBe(text)
    return readZip(zip).get(name)!.toString()
  }

  it.each([
    [OLD, SHORT],
    [`${HEAD} · pid=4 (node cli.js reset) · parent=unknown`, `${HEAD} · pid=4 (node cli.js) · parent=unknown`],
    [`${HEAD} · pid=4 (node cli.js logout) · parent=3 (unknown)`, `${HEAD} · pid=4 (node cli.js) · parent=3 (unknown)`],
    [`${HEAD} · pid=4 (node cli.js logout) · parent=3 (FIG=plum tool) · above=2 (tool a:plum) · above=1 (tmux: server)`,
      `${HEAD} · pid=4 (node cli.js) · parent=3 (unknown) · above=2 (tool) · above=1 (tmux: server)`],
    [`${AT} [auth] sign-in not removed (SIGN_IN_NOT_DELETED (EACCES)) · reason=logout · asked=sign-out button · pid=4 (node cli.js logout --fig) · parent=3 (tool --fig plum)`,
      `${AT} [auth] sign-in not removed (SIGN_IN_NOT_DELETED (EACCES)) · reason=logout · asked=sign-out button · pid=4 (node cli.js) · parent=3 (tool)`],
    [`${HEAD} · pid=4 (node cli.js logout) · parent=3 (tool --fig-token=plumpear) · above=2 (-zsh)`, `${HEAD} · pid=4 (node cli.js) · parent=3 (tool) · above=2 (-zsh)`],
    // Cut at 2 KB, in a command and in the words between two.
    [`${HEAD} · pid=4 (node cli.js logout) · parent=3 (tool --fig ${'plum '.repeat(400)}…`, `${HEAD} · pid=4 (node cli.js) · parent=3 (tool`],
    [`${HEAD} · pid=4 (node cli.js logout) · parent=3 (tool --fig plum) · abo…`, `${HEAD} · pid=4 (node cli.js) · parent=3 (tool`],
  ])('says each process by its program, in both files (%#)', (old, short) => {
    for (const name of ['harness.log', REMOVALS_FILE]) {
      expect(exported(`${old}\n`, { name })).toBe(`${short}\n`)
      expect(exported(old, { name })).toBe(short)
      expect(exported(`${short}\n`, { name })).toBe(`${short}\n`)
    }
  })

  it('copies every other line as it is', () => {
    const before = [
      '    at a line with no time', '', `${AT} [backend] said "${OLD}"`, `${AT}  ${OLD}`, ` ${OLD}`, `[auth] sign-in removed · pid=4 (tool --fig plum)`,
      `${AT} [auth] signed in · pid=4 (tool --fig plum)`, `${AT} [auth] sign-in asked · pid=4 (tool --fig plum)`, '    at one more', '\r', `${AT} [daemon] ready\r`, '',
    ].join('\n')
    const after = `${NEXT}    at a line with no time\n\n\r\n${AT} the end\n    at its last line`
    expect(exported(before + after)).toBe(before + after)
    expect(exported(`${before}${OLD}\n${after}`)).toBe(`${before}${SHORT}\n${after}`)
    expect(exported(`${before}${SHORT}\n${after}`)).toBe(`${before}${SHORT}\n${after}`)
  })

  it('leaves out the other lines of a command line that had several, up to the next line with a time', () => {
    const several = `${HEAD} · pid=4 (node cli.js logout) · parent=3 (tool --fig\nplum\n\n  pear [auth] sign-in \r\n${OLD.slice(24)}\npear) · above=2 (-zsh)`
    const first = `${HEAD} · pid=4 (node cli.js) · parent=3 (tool`
    for (const name of ['harness.log', REMOVALS_FILE]) {
      expect(exported(`${several}\n${OLD}\n${several}\n${NEXT}    at a line with no time\n`, { name })).toBe(`${first}\n\n${SHORT}\n${first}\n\n${NEXT}    at a line with no time\n`)
      expect(exported(several, { name })).toBe(`${first}\n`)
    }
    // The kept file holds the last 20 lines, whose first can be the rest of one.
    expect(exported(`plum\npear) · above=2 (-zsh)\n${OLD}\n`, { name: REMOVALS_FILE })).toBe(`${SHORT}\n`)
  })

  it.each([
    ['pid=4 (node cli.js\nplum) · parent=3 (-zsh)', 'pid=4 (node cli.js'],
    ['pid=4 (tool\nplum pear) · parent=3 (-zsh)', 'pid=4 (tool'],
    ['pid=4 (node cli.js) · parent=3 (tool\nplum) · above=2 (-zsh)', 'pid=4 (node cli.js) · parent=3 (tool'],
    ['pid=4 (node cli.js) · parent=3 (-zsh)\nplum', 'pid=4 (node cli.js) · parent=3 (-zsh)'],
  ])('leaves out the lines after a sign-out line that is short already (%#)', (old, short) => {
    for (const head of [HEAD, HEAD.replace('sign-in removed', 'sign-in not removed (SIGN_IN_NOT_DELETED (EACCES))')]) {
      for (const name of ['harness.log', REMOVALS_FILE]) {
        expect(exported(`${head} · ${old}\n${NEXT}    at a line with no time\n`, { name })).toBe(`${head} · ${short}\n${NEXT}    at a line with no time\n`)
      }
    }
  })

  it('leaves them out where the first line of theirs is cut off', () => {
    const rest = 'plum\npear) · above=2 (-zsh)\n', end = `${NEXT}    at a line with no time\n`
    const text = `${NEXT}${HEAD} · pid=4 (node cli.js logout) · parent=3 (tool --fig\n${rest}${end}`
    // By the export: every cut from the sign-out line's second character to the line after it.
    const line = Buffer.byteLength(text) - Buffer.byteLength(NEXT)
    for (let tail = Buffer.byteLength(end); tail < line; tail++) expect(exported(text, { tail }), String(tail)).toBe(end)
    expect(exported(text, { tail: line })).toBe(`${HEAD} · pid=4 (node cli.js) · parent=3 (tool\n${end}`)
    // By the log's own trim (log.ts), whose line then stands first.
    const trimmed = `${AT} [log] trimmed — dropped the oldest 5 MB (cap 10 MB)\n`
    expect(exported(`${trimmed}${rest}${end}`)).toBe(`${trimmed}${end}`)
  })

  it('blanks a home folder with a space in its name before a command is cut to its program', () => {
    const home = 'C:\\Users\\Some One'
    vi.stubEnv('HOME', home)
    vi.stubEnv('USERPROFILE', home)
    expect(exported(`${HEAD} · pid=4 (${home}\\AppData\\Local\\programs\\nodejs\\node.exe cli.js logout)\n`, { home }))
      .toBe(`${HEAD} · pid=4 (~\\AppData\\Local\\programs\\nodejs\\node.exe cli.js)\n`)
    // As 0.7.98 wrote it, the home written out.
    expect(exported(`${HEAD} · pid=4 (${home}\\x\\node.exe) · parent=3 ("${home}\\x\\tool.exe" run)\n`, { home })).toBe(`${HEAD} · pid=4 (~\\x\\node.exe) · parent=3 ("~\\x\\tool.exe" run)\n`)
  })

  it('copies a new line as before: blanked, and nothing else', () => {
    vi.stubEnv('HOME', '/Users/somebody')
    vi.stubEnv('USERPROFILE', '/Users/somebody')
    const line = `${HEAD} · pid=4 (node /srv/me@h.invalid/cli.js) · parent=3 (tool /Users/somebody) · above=2 (/Users/somebody/bin/tool)\n`
    const blanked = `${HEAD} · pid=4 (node /srv/<email>/cli.js) · parent=3 (tool ~) · above=2 (~/bin/tool)\n`
    for (const name of ['harness.log', REMOVALS_FILE]) expect(exported(line, { name, home: '/Users/somebody' })).toBe(blanked)
  })

  it('answers for a long text', () => {
    const words = ' [auth] sign-in removed '.repeat(200_000)
    for (const text of [words, `${HEAD} · pid=4 (tool ${words})`, `${OLD}\n${'plum\n'.repeat(1_000_000)}`]) {
      const root = mkdtempSync(join(tmpdir(), 'bundle-'))
      writeFileSync(join(root, 'harness.log'), text)
      const started = performance.now()
      buildLogBundle({ logsDir: join(root, 'none'), dataDir: root, version: '0', home: '/Users/nobody', redact: (t) => t })
      expect(performance.now() - started).toBeLessThan(2_000)
    }
  })
})
