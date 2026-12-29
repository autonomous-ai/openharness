import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { canLinkFiles } from '../testing/canLinkFiles.js'
import { answers, silentDisk } from '../testing/silentDisk.js'
import { LOOK_MS } from './answered.js'
import { copySession, type SessionFiles } from './copy.js'

vi.mock('node:fs/promises', async (real) => (await import('../testing/silentDisk.js')).withSilentDisk(await real()))

let root = '', shared = '', into = ''
let logged: string[] = []
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'accounts-copy-')))
  shared = join(root, 'person', 'chats')
  into = join(root, 'account')
  mkdirSync(shared, { recursive: true })
  mkdirSync(into)
  // As every account's conversations are System default's: the account's folder leads to the person's.
  symlinkSync(shared, join(into, 'chats'), 'junction')
  logged = []
  for (const level of ['log', 'info', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation((...line) => { logged.push(line.map(String).join(' ')) })
})
afterEach(async () => {
  await answers()
  vi.useRealTimers()
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
})

const session = (): SessionFiles => ({ transcript: { from: join(shared, 'one.jsonl'), to: join(into, 'chats', 'one.jsonl') } })
const files = (): string[] => readdirSync(root, { recursive: true, encoding: 'utf8' }).sort()

it('writes nothing, and answers the transcript\'s size as it is now, which the restart names', async () => {
  writeFileSync(join(shared, 'one.jsonl'), 'talk 1\n')
  const before = files()
  expect(await copySession(session())).toEqual({ ok: true, bytes: 7, total: 0, ms: expect.any(Number) })
  expect(files()).toEqual(before)
  expect(logged).toEqual([expect.stringMatching(/^\[accounts\] session copied · 0 files · 0\.0 MB · \d+ ms$/)])
})

describe('fails, and says no name or folder', () => {
  it.each([
    ['the transcript is gone', () => {}],
    ['the transcript is a folder', () => mkdirSync(join(shared, 'one.jsonl'))],
  ])('as %s', async (_, change) => {
    change()
    expect(await copySession(session())).toEqual({ ok: false, why: 'failed' })
    expect(logged).toEqual([expect.stringMatching(/^\[accounts\] session not copied \(\w+\) · \d+ ms$/)])
  })

  it.skipIf(!canLinkFiles)('as the transcript is a link: what that leads to can be a login', async () => {
    writeFileSync(join(root, 'login.json'), 'made-up')
    symlinkSync(join(root, 'login.json'), join(shared, 'one.jsonl'))
    expect(await copySession(session())).toEqual({ ok: false, why: 'failed' })
  })

  it('as its disk does not answer, with one question under way', async () => {
    writeFileSync(join(shared, 'one.jsonl'), 'talk 1\n')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    silentDisk.path = shared
    const copying = copySession(session())
    await vi.waitFor(() => expect(silentDisk.asked).toHaveLength(1))
    await vi.advanceTimersByTimeAsync(LOOK_MS)
    expect(await copying).toEqual({ ok: false, why: 'failed' })
    expect(logged).toEqual([expect.stringContaining('disk given up on'), expect.stringMatching(/^\[accounts\] session not copied \(ETIMEDOUT\) · \d+ ms$/)])
  })
})

