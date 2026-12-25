/**
 * The drop folder and its cleaning, on a real folder: each test has a data folder of its own, made for it and checked to
 * be the one the module took before anything runs, as what is tested deletes files. Only the clock and the timers are
 * faked; `utimes` makes a file old.
 */
import {
  chmodSync, existsSync, linkSync, lstatSync, lutimesSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmdirSync,
  rmSync, symlinkSync, truncateSync, utimesSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const HOUR = 60 * 60 * 1000
const MB = 1024 * 1024

/** What happens on the disk while a sweep is at work: right after its [look]th look at a path, and before it lists. */
const meanwhile = vi.hoisted(() => ({
  looked: null as ((path: string, look: number) => void) | null,
  listing: null as (() => Promise<void>) | null,
}))
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>()
  const looks = new Map<string, number>()
  return {
    ...fs,
    lstat: async (path: string) => {
      const info = await fs.lstat(path)
      looks.set(path, (looks.get(path) ?? 0) + 1)
      meanwhile.looked?.(path, looks.get(path)!)
      return info
    },
    readdir: async (path: string) => {
      await meanwhile.listing?.()
      return fs.readdir(path)
    },
  }
})

let data: string
let folder: string
let drops: typeof import('./pasteDropFiles.js')

beforeEach(async () => {
  data = mkdtempSync(join(tmpdir(), 'paste-drops-'))
  folder = join(data, 'paste-drops')
  vi.stubEnv('ADAPTER_DATA_DIR', data)
  vi.resetModules()
  if ((await import('../config/env.js')).env.ADAPTER_DATA_DIR !== data) throw new Error('not this test\'s own data folder')
  drops = await import('./pasteDropFiles.js')
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
})

afterEach(async () => {
  meanwhile.looked = null
  meanwhile.listing = null
  // One runs at a time, so this waits for the sweep a paste left under way: it would log into the next test.
  await drops.sweepPasteDrops()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  rmSync(data, { recursive: true, force: true })
})

const hoursAgo = (hours: number) => new Date(Date.now() - hours * HOUR)

/** A file in the drop folder, or at [name] from it, [hours] old. */
function put(name: string, hours: number, bytes = 5): string {
  const path = join(folder, name)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, '')
  truncateSync(path, bytes) // sparse: no disk is filled
  utimesSync(path, hoursAgo(hours), hoursAgo(hours))
  return path
}

const mode = (path: string) => lstatSync(path).mode & 0o777
const gone = (path: string) => vi.waitFor(() => expect(existsSync(path)).toBe(false))
const timerSet = () => vi.waitFor(() => expect(vi.getTimerCount()).toBe(1))

describe('when a file goes', () => {
  it('at the start a file of 25 hours goes, one of 23 stays', async () => {
    const old = put('11111111-old.pdf', 25), young = put('22222222-young.pdf', 23)
    await drops.sweepPasteDrops()
    expect([existsSync(old), existsSync(young)]).toEqual([false, true])
    await vi.advanceTimersByTimeAsync(HOUR)
    await gone(young)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a file put down goes after its 24 hours with nobody pasting again', async () => {
    const dropped = await drops.writePasteDropFile('report.pdf', new Uint8Array([1, 2]))
    const image = await drops.writePasteImageFile(new Uint8Array([3]))
    await timerSet()
    await vi.advanceTimersByTimeAsync(23 * HOUR)
    expect([existsSync(dropped), existsSync(image)]).toEqual([true, true])
    await vi.advanceTimersByTimeAsync(HOUR)
    await gone(dropped)
    await gone(image)
  })

  it('the sweep takes a kept picture and a kept file by their day', async () => {
    const kept = [await drops.keepPicture(new Uint8Array([1])), await drops.keepFile('report.pdf', new Uint8Array([2]))]
    await timerSet()
    await vi.advanceTimersByTimeAsync(23 * HOUR)
    expect(kept.map(existsSync)).toEqual([true, true])
    await vi.advanceTimersByTimeAsync(HOUR)
    for (const path of kept) await gone(path)
  })

  it('past 500 MB the oldest go first until it fits', async () => {
    const files = [5, 3, 1, 4, 2].map((hours) => put(`${hours}0000000-${hours}h.bin`, hours, 150 * MB))
    await drops.sweepPasteDrops()
    expect(files.filter(existsSync).map((path) => basename(path).slice(9))).toEqual(['3h.bin', '1h.bin', '2h.bin'])
  })

  it('past 500 MB a guest\'s go before any of the owner\'s, however new, and after what is past its day', async () => {
    const old = put('10000000-old.bin', 25, 100 * MB)
    const mine = [put('20000000-mine.bin', 20, 200 * MB), put('file-30000000-mine.pdf', 19, 200 * MB)]
    const guests = [3, 2, 1].map((hours) => put(`guest-${hours}0000000-${hours}h.bin`, hours, 60 * MB))
    await drops.sweepPasteDrops()
    expect([old, ...mine, ...guests].map(existsSync)).toEqual([false, true, true, false, false, true])
    // The timer is the owner's oldest file's, though the guest's was looked at first.
    await vi.advanceTimersByTimeAsync(4 * HOUR)
    await gone(mine[0]!)
  })

  it('a guest\'s file is known by its name, and is none a message can name', async () => {
    const image = await drops.writePasteImageFile(new Uint8Array([1]), true), file = await drops.writePasteDropFile('report.pdf', new Uint8Array([1]), true)
    expect(basename(image)).toMatch(/^guest-[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\.png$/)
    expect(basename(file)).toMatch(/^guest-[0-9a-f]{8}-report\.pdf$/)
    for (const path of [image, file]) expect(drops.takeKept(`x\n${path}`)).toBeNull()
  })

  it('a held file stays, whatever its age or the size, and goes at the next sweep once let go', async () => {
    const held = put('11111111-held.bin', 25, 600 * MB)
    const letGo = drops.holdDrops([held]), other = drops.holdDrops([held])
    await drops.sweepPasteDrops()
    expect(existsSync(held)).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
    letGo()
    letGo() // twice is once: the other message still names it
    await drops.sweepPasteDrops()
    expect(existsSync(held)).toBe(true)
    other() // with nobody pasting again
    await gone(held)
  })

  it('a file dated ahead stays, and no timer is longer than a day', async () => {
    const ahead = put('11111111-ahead.pdf', -365 * 24)
    const set = vi.spyOn(globalThis, 'setTimeout')
    await drops.sweepPasteDrops()
    expect(existsSync(ahead)).toBe(true)
    expect(set.mock.calls.map(([, ms]) => ms)).toEqual([24 * HOUR])
  })

  it('an empty or missing folder: no timer is set and nothing is made', async () => {
    await drops.sweepPasteDrops()
    expect(readdirSync(data)).not.toContain('paste-drops')
    expect(vi.getTimerCount()).toBe(0)
    mkdirSync(folder)
    await drops.sweepPasteDrops()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('the timer keeps no process alive', async () => {
    put('11111111-a.pdf', 1)
    const set = vi.spyOn(globalThis, 'setTimeout')
    await drops.sweepPasteDrops()
    expect(set.mock.results.map(({ value }) => (value as NodeJS.Timeout).hasRef())).toEqual([false])
  })
})

describe('what is never touched', () => {
  it('a folder or a link in there is not followed: the link itself goes by its own age, a folder stays', async () => {
    const outside = join(data, 'outside')
    mkdirSync(outside)
    const mine = put('../outside/mine.pdf', 48), fresh = put('../outside/fresh.pdf', 0)
    const inside = put('11111111-folder/22222222-inside.pdf', 48)
    utimesSync(dirname(inside), hoursAgo(48), hoursAgo(48))
    const link = (name: string, to: string, hours: number) => {
      symlinkSync(to, join(folder, name))
      lutimesSync(join(folder, name), hoursAgo(hours), hoursAgo(hours))
      return name
    }
    const young = link('33333333-young.pdf', mine, 1)
    link('44444444-old.pdf', fresh, 25)
    link('55555555-old-folder', outside, 25)
    await drops.sweepPasteDrops()
    expect(readdirSync(folder).sort()).toEqual(['11111111-folder', young])
    expect([mine, fresh, inside].map(existsSync)).toEqual([true, true, true])
  })

  it('a file by a name the folder never gave stays', async () => {
    const others = ['notes.txt', '.DS_Store', '1234567-short.pdf', 'x11111111-a.pdf', 'picture-cat.png', 'file-notes.txt', 'my-file-11111111-a.pdf']
      .map((name) => put(name, 48, 600 * MB))
    await drops.sweepPasteDrops()
    expect(others.filter((path) => !existsSync(path))).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a link in the place of the folder: nothing behind it goes or changes', async () => {
    const mine = put('../elsewhere/20261224-mine.pdf', 48)
    const before = mode(dirname(mine))
    symlinkSync(dirname(mine), folder)
    await drops.sweepPasteDrops()
    expect(existsSync(mine)).toBe(true)
    expect(mode(dirname(mine))).toBe(before)
  })

  // The sweep lists the folder with a look at each file, then looks once more right before it deletes one.
  describe('between the look and the delete', () => {
    let file: string
    const after = (look: number, act: () => void) => {
      meanwhile.looked = (path, at) => { if (path === file && at === look) act() }
    }
    beforeEach(() => { file = put('11111111-report.pdf', 25) })

    it('a message takes hold of the file: it stays', async () => {
      after(2, () => { drops.holdDrops([file]) })
      await drops.sweepPasteDrops()
      expect(existsSync(file)).toBe(true)
    })

    it('the file is written again: it stays for its new day', async () => {
      after(1, () => { writeFileSync(file, 'new') })
      await drops.sweepPasteDrops()
      expect(readFileSync(file, 'utf8')).toBe('new')
    })

    it('a link takes its place: the link goes, never what it leads to', async () => {
      const mine = put('../mine.pdf', 0)
      after(2, () => { rmSync(file); symlinkSync(mine, file) })
      await drops.sweepPasteDrops()
      expect(existsSync(mine)).toBe(true)
      expect(readdirSync(folder)).toEqual([])
    })

    it('a folder takes its place: it stays, the log names a kind and no file, and an hour later it is tried again', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const aside = join(data, 'aside.pdf')
      after(2, () => { renameSync(file, aside); mkdirSync(file); writeFileSync(join(file, 'in-it'), 'x') })
      await drops.sweepPasteDrops()
      expect(readdirSync(file)).toEqual(['in-it'])
      expect(warn.mock.calls).toEqual([[expect.stringMatching(/^\[paste-drops\] 1 not removed · E[A-Z]+$/)]])
      rmSync(join(file, 'in-it'))
      rmdirSync(file)
      renameSync(aside, file)
      await vi.advanceTimersByTimeAsync(HOUR)
      await gone(file)
    })

    it('their own pastes take two back, one looked at and one only listed: nothing is wrong', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const both = [file, put('22222222-image.png', 25)]
      meanwhile.looked = (path) => { if (both.includes(path)) for (const each of both) rmSync(each, { force: true }) }
      await drops.sweepPasteDrops()
      expect(warn).not.toHaveBeenCalled()
      expect(vi.getTimerCount()).toBe(0)
    })
  })
})

describe('a paste', () => {
  it('does not wait for the cleaning', async () => {
    let list = () => {}
    const listing = new Promise<void>((resolve) => { list = resolve })
    meanwhile.listing = () => listing
    const path = await drops.writePasteDropFile('report.pdf', new Uint8Array([1, 2]))
    expect([...readFileSync(path)]).toEqual([1, 2])
    list()
  })

  it('goes in when the folder cannot be cleaned: the log names no path, and an hour later it is tried again', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const old = put('11111111-old.pdf', 25)
    meanwhile.listing = async () => { throw Object.assign(new Error(`EMFILE: too many open files, scandir '${folder}'`), { code: 'EMFILE' }) }
    const path = await drops.writePasteImageFile(new Uint8Array([1]))
    await timerSet()
    expect([existsSync(path), existsSync(old)]).toEqual([true, true])
    expect(warn.mock.calls).toEqual([['[paste-drops] not cleaned · EMFILE']])
    meanwhile.listing = null
    await vi.advanceTimersByTimeAsync(HOUR)
    await gone(old)
    expect(existsSync(path)).toBe(true)
  })

  it('a name with a line break or a control character loses it', async () => {
    const named = async (name: string) => basename(await drops.writePasteDropFile(name, new Uint8Array([1])))
    expect(await named('a\nb\u0007.pdf')).toMatch(/^[0-9a-f]{8}-a_b_\.pdf$/)
    expect(await named('a\u2028b\u009b.pdf')).toMatch(/^[0-9a-f]{8}-a_b_\.pdf$/)
    expect(await named(' report.pdf\n')).toMatch(/^[0-9a-f]{8}-report\.pdf$/)
    expect(await named('../..\\x\0.pdf')).toMatch(/^[0-9a-f]{8}-\.\._\.\._x_\.pdf$/)
    expect(await named(' ')).toMatch(/^[0-9a-f]{8}-file$/)
    expect(readdirSync(folder)).toHaveLength(5)
  })

  // 120 characters were up to 360 bytes, and Linux takes 255 in a name: such a file was not put down at all.
  it.each([
    ['in Chinese', `${'報告'.repeat(60)}.pdf`, `${'報告'.repeat(60)}.pdf`.slice(-69)], // 65 of 3 bytes, and 4
    ['of characters of 4 bytes', `${'😀'.repeat(60)}.jpeg`, `${'😀'.repeat(48)}.jpeg`],
    ['in plain letters', `${'a'.repeat(300)}.pdf`, `${'a'.repeat(196)}.pdf`],
  ])('a long name %s: 200 bytes at most, whole characters, its ending kept', async (_what, name, cut) => {
    expect(Buffer.byteLength(cut)).toBeLessThanOrEqual(200)
    expect(basename(await drops.writePasteDropFile(name, new Uint8Array([1]))).slice('11111111-'.length)).toBe(cut)
    expect(basename(await drops.keepFile(name, new Uint8Array([1]))).slice('file-11111111-'.length)).toBe(cut)
  })
})

/** What the owner's phone puts down before its message, and what a message that names it takes (#6162). */
describe('files kept for a message', () => {
  const ONE = new Uint8Array([1])
  const ID = '1b4e28ba-2fa1-41d2-883f-0016d3cca42'
  /** A picture's name, another for each [n] up to 15. */
  const picture = (n: number) => `picture-${ID}${n.toString(16)}.png`
  const taken = (text: string) => {
    const message = drops.takeKept(text)
    if (message === null || message === 'gone') throw new Error(`not taken: ${message}`)
    return message
  }

  it('the pictures come off, the other files stand under the words, each in the order picked', async () => {
    const pic1 = await drops.keepPicture(ONE), pdf = await drops.keepFile('report.pdf', ONE), pic2 = await drops.keepPicture(ONE)
    expect([pic1, pdf, pic2].map(dirname)).toEqual([folder, folder, folder])
    expect(basename(pic1)).toMatch(/^picture-[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\.png$/)
    expect(basename(pdf)).toMatch(/^file-[0-9a-f]{8}-report\.pdf$/)
    expect(drops.takeKept(`Fix it\n${pic1}\n${pdf}\n${pic2}`)).toMatchObject({ words: `Fix it\n${pdf}`, pictures: [pic1, pic2] })
    expect(drops.takeKept(`Two\n\nlines\n${pic2}`)).toMatchObject({ words: 'Two\n\nlines', pictures: [pic2] })
    expect(drops.takeKept(`Read it\n${pdf}`)).toMatchObject({ words: `Read it\n${pdf}`, pictures: [] })
    // No words: the paths alone.
    expect(drops.takeKept(`${pic2}\n${pic1}`)).toMatchObject({ words: '', pictures: [pic2, pic1] })
    expect(drops.takeKept(`${pic1}\n${pdf}`)).toMatchObject({ words: pdf, pictures: [pic1] })
    expect(drops.takeKept(`\n${pic1}`)).toMatchObject({ words: '', pictures: [pic1] })
    // One further up is a word like any other.
    expect(drops.takeKept(`${pic1}\nand\n${pic2}`)).toMatchObject({ words: `${pic1}\nand`, pictures: [pic2] })
  })

  it('known by their names alone, so after a restart of the daemon too', async () => {
    const pic = await drops.keepPicture(ONE)
    vi.resetModules()
    const restarted = await import('./pasteDropFiles.js')
    expect(restarted).not.toBe(drops)
    expect(restarted.takeKept(`Fix it\n${pic}`)).toMatchObject({ words: 'Fix it', pictures: [pic] })
  })

  it.each([
    'report.pdf', ' a b .pdf ', 'a\nb\u0007.pdf', 'a/b\\c.pdf', '..', ' ', 'cafe\u0301.pdf', 'lone\ud800.pdf',
    `${'報告'.repeat(60)}.pdf`, `${'x'.repeat(50)} ${'y'.repeat(195)}.pdf`, // the second is cut right before its space
  ])('a file by the name %j is known by the path it was given', async (name) => {
    const path = await drops.keepFile(name, ONE)
    expect(path.split('\n')).toHaveLength(1)
    expect(dirname(path)).toBe(folder)
    expect(drops.takeKept(`Read it\n${path}`)).toMatchObject({ words: `Read it\n${path}`, pictures: [] })
  })

  // Whatever such a text says, nothing is looked at, held or taken off: it is typed.
  describe('text stays text', () => {
    let pic: string, pdf: string
    beforeEach(() => {
      pic = put(picture(1), 0)
      pdf = put('file-1b4e28ba-report.pdf', 0)
      // So nothing below is text only because no such file is there.
      for (const name of [`../${picture(1)}`, `below/${picture(1)}`, `../paste-drops-2/${picture(1)}`, '1b4e28ba-report.pdf', `${ID}1.png`,
        `picture-${ID}1.jpg`, `picture-${ID}1.png.pdf`, 'picture-1.png', 'file-report.pdf', 'file-1b4e28ba-']) put(name, 0)
    })

    it.each<[string, () => string]>([
      ['no path at all', () => 'Fix it'],
      ['no text at all', () => ''],
      ['a path that is not the last line', () => `${pic}\nFix it`],
      ['a line break behind it', () => `x\n${pic}\n`],
      ['a space behind a picture', () => `x\n${pic} `],
      ['a space behind a file', () => `x\n${pdf} `],
      ['a space before it', () => `x\n ${pic}`],
      ['words before it', () => `x\nsee ${pic}`],
      ['a carriage return behind a picture', () => `x\r\n${pic}\r`],
      ['a carriage return behind a file', () => `x\r\n${pdf}\r`],
      ['a carriage return as the line end before it', () => `x\r${pic}`],
      ['a line separator as the line end before it', () => `x\u2028${pic}`],
      ['a line separator behind a file', () => `x\n${pdf}\u2028`],
      ['a file: link', () => `x\nfile://${pic}`],
      ['its name alone', () => `x\n${basename(pic)}`],
      ['the folder above, by ..', () => `x\n${folder}/../${picture(1)}`],
      ['out by .. and in again', () => `x\n${folder}/../paste-drops/${basename(pic)}`],
      ['.. behind a name that is known', () => `x\n${pdf}/../${basename(pic)}`],
      ['a dot between', () => `x\n${folder}/./${basename(pic)}`],
      ['a doubled slash', () => `x\n${folder}//${basename(pic)}`],
      ['a doubled slash in front', () => `x\n/${pic}`],
      ['a folder below', () => `x\n${folder}/below/${picture(1)}`],
      ['a folder whose name only begins so', () => `x\n${folder}-2/${picture(1)}`],
      ['the folder in other letters', () => `x\n${join(data, 'PASTE-DROPS', basename(pic))}`],
      ['a picture in other letters', () => `x\n${join(folder, basename(pic).toUpperCase())}`],
      ['a picture\'s id in other letters', () => `x\n${join(folder, basename(pic).replace('1b4e', '1B4E'))}`],
      ['a file as a paste puts it down today', () => `x\n${join(folder, '1b4e28ba-report.pdf')}`],
      ['a picture as a paste puts it down today', () => `x\n${join(folder, `${ID}1.png`)}`],
      ['a picture that is no PNG by its name', () => `x\n${join(folder, `picture-${ID}1.jpg`)}`],
      ['more behind a picture\'s name', () => `x\n${join(folder, `picture-${ID}1.png.pdf`)}`],
      ['a picture without an id', () => `x\n${join(folder, 'picture-1.png')}`],
      ['a file without an id', () => `x\n${join(folder, 'file-report.pdf')}`],
      ['a file without a name', () => `x\n${join(folder, 'file-1b4e28ba-')}`],
      ['a file whose name was never given so', () => `x\n${folder}/file-1b4e28ba- report.pdf`],
      ['a file whose name is longer than one given', () => `x\n${folder}/file-1b4e28ba-${'a'.repeat(201)}`],
    ])('%s', (_what, text) => {
      expect(drops.takeKept(text())).toBeNull()
    })
  })

  describe('gone, so the whole message is', () => {
    let pic: string, pdf: string
    beforeEach(() => {
      pic = put(picture(1), 0)
      pdf = put('file-1b4e28ba-report.pdf', 0)
    })

    it.each<[string, () => string]>([
      ['a picture that was deleted', () => { rmSync(pic); return pic }],
      ['a file that was deleted', () => { rmSync(pdf); return pdf }],
      ['a link to a file of the person\'s', () => { rmSync(pic); symlinkSync(put('../mine.png', 0), pic); return pic }],
      ['a link to another one there', () => { rmSync(pdf); symlinkSync(pic, pdf); return pdf }],
      ['a link to nothing', () => { rmSync(pic); symlinkSync(join(data, 'nothing.png'), pic); return pic }],
      ['a folder by a picture\'s name', () => { rmSync(pic); mkdirSync(pic); return pic }],
      ['a folder by a file\'s name', () => { rmSync(pdf); mkdirSync(pdf); return pdf }],
      // A Mac's disk finds the file by these too; no name of the folder's is spelled so.
      ['a file in other letters', () => join(folder, 'file-1b4e28ba-Report.pdf')],
      ['a file with its accent written otherwise', () => { put('file-2b4e28ba-cafe\u0301.pdf', 0); return join(folder, 'file-2b4e28ba-caf\u00e9.pdf') }],
    ])('%s', (_what, path) => {
      const other = put(picture(2), 0), named = path()
      expect(drops.takeKept(`x\n${other}\n${named}`)).toBe('gone')
      expect(drops.takeKept(`x\n${named}\n${other}`)).toBe('gone')
      expect(existsSync(other)).toBe(true)
    })

    it('a link in the place of the folder', () => {
      renameSync(folder, join(data, 'elsewhere'))
      symlinkSync(join(data, 'elsewhere'), folder)
      expect(existsSync(pic)).toBe(true)
      expect(drops.takeKept(`x\n${pic}`)).toBe('gone')
    })

    it('eleven of them; ten go', () => {
      const eleven = Array.from({ length: 11 }, (_, n) => put(picture(n), 0))
      expect(drops.takeKept(`x\n${eleven.join('\n')}`)).toBe('gone')
      expect(eleven.filter((path) => !existsSync(path))).toEqual([])
      expect(drops.takeKept(`x\n${eleven.slice(1).join('\n')}`)).toMatchObject({ words: 'x', pictures: eleven.slice(1) })
    })
  })

  it('held until it ended: a sweep past 24 hours takes neither; then the picture goes at once, the file by its day', async () => {
    const pic = put(picture(1), 23), old = put('file-1b4e28ba-old.pdf', 23), young = put('file-2b4e28ba-young.pdf', 1)
    const message = taken([pic, old, young].join('\n'))
    await vi.advanceTimersByTimeAsync(2 * HOUR)
    await drops.sweepPasteDrops()
    expect([pic, old, young].map(existsSync)).toEqual([true, true, true])
    message.ended()
    expect(existsSync(pic)).toBe(false)
    await drops.sweepPasteDrops()
    expect([old, young].map(existsSync)).toEqual([false, true])
    await vi.advanceTimersByTimeAsync(21 * HOUR)
    await gone(young)
  })

  it('the same message come twice: its pictures stay until both have ended, however often one says so', () => {
    const pic = put(picture(1), 0)
    const first = taken(`x\n${pic}`), copy = taken(`x\n${pic}`)
    copy.ended()
    copy.ended()
    expect(existsSync(pic)).toBe(true)
    first.ended()
    expect(existsSync(pic)).toBe(false)
    first.ended()
    expect(drops.takeKept(`x\n${pic}`)).toBe('gone')
  })

  it('what took a picture\'s place since: a link goes, never what it leads to, a folder stays, and nothing is logged', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const mine = put('../mine.png', 0), linked = put(picture(1), 0), made = put(picture(2), 0)
    const message = taken(`${linked}\n${made}`)
    rmSync(linked)
    symlinkSync(mine, linked)
    rmSync(made)
    mkdirSync(made)
    message.ended()
    await drops.sweepPasteDrops()
    expect(existsSync(mine)).toBe(true)
    expect(readdirSync(folder)).toEqual([basename(made)])
    expect(warn).not.toHaveBeenCalled()
  })
})

describe.runIf(process.platform !== 'win32')('who may read them', () => {
  it('the folder is 0700 and a file in it 0600, one made before this too', async () => {
    const made = await drops.writePasteDropFile('new.pdf', new Uint8Array([1]))
    expect([mode(folder), mode(made)]).toEqual([0o700, 0o600])
    const before = put('11111111-before.pdf', 1)
    chmodSync(folder, 0o755)
    chmodSync(before, 0o644)
    await drops.sweepPasteDrops()
    expect([mode(folder), mode(before)]).toEqual([0o700, 0o600])
  })

  it('what a link there leads to keeps its mode, a link that takes a file\'s place right then too', async () => {
    const mine = put('../mine.pdf', 0), swapped = put('11111111-a.pdf', 1)
    symlinkSync(mine, join(folder, '22222222-link.pdf'))
    for (const path of [mine, swapped]) chmodSync(path, 0o644)
    meanwhile.looked = (path) => { if (path === swapped) { rmSync(swapped); symlinkSync(mine, swapped) } }
    await drops.sweepPasteDrops()
    expect(mode(mine)).toBe(0o644)
  })

  it('a file that has another name elsewhere keeps its mode, and its name there goes by its day', async () => {
    const mine = put('../mine.pdf', 23), name = join(folder, '11111111-mine.pdf')
    mkdirSync(folder)
    linkSync(mine, name)
    chmodSync(mine, 0o644)
    await drops.sweepPasteDrops()
    expect([mode(mine), existsSync(name)]).toEqual([0o644, true])
    await vi.advanceTimersByTimeAsync(HOUR)
    await gone(name)
    expect([mode(mine), existsSync(mine)]).toEqual([0o644, true])
  })

  it('a file whose mode cannot be changed goes by its day all the same', async () => {
    const file = put('11111111-a.pdf', 25)
    chmodSync(file, 0o044) // not even its owner may open it
    await drops.sweepPasteDrops()
    expect(existsSync(file)).toBe(false)
  })
})
