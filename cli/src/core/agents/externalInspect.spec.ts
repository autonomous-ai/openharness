import { afterEach, expect, it, vi } from 'vitest'
import { externalUnavailable, type ExternalSessionAnswer } from '../../lib/externalSessionWire.js'
import type { FolderAnswer } from '../../lib/folderCheck.js'
import { createExternalInspector } from './externalInspect.js'
const request = { sessionId: 'conversation', engine: 'claude' as const }
const free: ExternalSessionAnswer = { ok: true, request, session: null, owner: null, generation: null, busy: false }
const freeRead = { ...free, folder: null }
afterEach(() => vi.useRealTimers())

it('validates exact replies, isolates throws, and fences a response from an old worker generation', async () => {
  let epoch = 1
  let reply!: (value: ExternalSessionAnswer) => void
  const call = vi.fn<() => Promise<ExternalSessionAnswer>>(async () => free)
  const inspect = createExternalInspector({ call, generation: () => epoch })
  expect(await inspect(request)).toEqual(freeRead)
  call.mockRejectedValueOnce(new Error('reader unavailable'))
  expect(await inspect(request)).toEqual(externalUnavailable())
  call.mockImplementationOnce(() => new Promise(resolve => { reply = resolve }))
  const reading = inspect(request)
  await Promise.resolve()
  epoch++
  reply(free)
  expect(await reading).toEqual(externalUnavailable())
  expect(await inspect(request)).toEqual(freeRead)
})

it('holds after a deadline without releasing hung work slots; a replacement worker gets fresh slots', async () => {
  vi.useFakeTimers()
  let epoch = 1
  const replies: Array<(value: ExternalSessionAnswer) => void> = []
  const call = vi.fn(() => new Promise<ExternalSessionAnswer>(resolve => replies.push(resolve)))
  const inspect = createExternalInspector({ call, generation: () => epoch, timeoutMs: 50 })
  const waiting = Array.from({ length: 4 }, () => inspect(request))
  await vi.advanceTimersByTimeAsync(51)
  expect(await Promise.all(waiting)).toEqual(Array(4).fill(externalUnavailable()))
  expect((await inspect(request)).ok).toBe(false)
  expect(call).toHaveBeenCalledTimes(4)
  epoch++
  const fresh = inspect(request)
  await Promise.resolve()
  replies[4](free)
  expect(await fresh).toEqual(freeRead)
  for (const reply of replies.slice(0, 4)) reply(free)
  await Promise.resolve()
  call.mockResolvedValue(free)
  expect(await inspect(request)).toEqual(freeRead)
})

it('the conversation\'s folder is asked after the search answers; nothing is asked with no conversation or no answer', async () => {
  const session = { ...request, cwd: '/work/proj', title: '', origin: 'terminal' as const, mtime: 1, transcriptPath: null }
  let reply!: (value: ExternalSessionAnswer) => void
  const call = vi.fn(() => new Promise<ExternalSessionAnswer>(resolve => { reply = resolve }))
  const checkFolder = vi.fn(async (_: string): Promise<FolderAnswer> => 'not-answering')
  const inspect = createExternalInspector({ call, generation: () => 1, checkFolder })
  const reading = inspect(request)
  await Promise.resolve()
  expect(checkFolder).not.toHaveBeenCalled()
  reply({ ...free, session })
  expect(await reading).toEqual({ ...free, session, folder: 'not-answering' })
  expect(checkFolder).toHaveBeenCalledWith('/work/proj')
  checkFolder.mockClear()
  call.mockResolvedValueOnce(free)
  expect(await inspect(request)).toEqual(freeRead)
  call.mockRejectedValueOnce(new Error('reader unavailable'))
  expect(await inspect(request)).toEqual(externalUnavailable())
  expect(checkFolder).not.toHaveBeenCalled()
})

// The final read before an admission: its folder, which can take 2 s, is asked first, so the owner and turn the
// admission acts on are the search's latest. A read naming another folder asks that one too: the caller admits nothing on it.
it('a read given the folder it was read in before asks that folder first, and again only for another folder', async () => {
  const session = { ...request, cwd: '/work/proj', title: '', origin: 'terminal' as const, mtime: 1, transcriptPath: null }
  let answer!: (value: FolderAnswer) => void
  const checkFolder = vi.fn((_: string) => new Promise<FolderAnswer>(resolve => { answer = resolve }))
  const call = vi.fn(async (): Promise<ExternalSessionAnswer> => ({ ...free, session }))
  const inspect = createExternalInspector({ call, generation: () => 1, checkFolder })
  const reading = inspect(request, '/work/proj')
  await Promise.resolve()
  expect(checkFolder).toHaveBeenCalledExactlyOnceWith('/work/proj')
  expect(call).not.toHaveBeenCalled()
  answer('folder')
  expect(await reading).toEqual({ ...free, session, folder: 'folder' })
  expect(checkFolder).toHaveBeenCalledOnce()

  checkFolder.mockClear()
  checkFolder.mockResolvedValueOnce('folder').mockResolvedValueOnce('missing')
  expect(await inspect(request, '/work/old')).toEqual({ ...free, session, folder: 'missing' })
  expect(checkFolder.mock.calls).toEqual([['/work/old'], ['/work/proj']])
})

// A person's own adoption means now: its folder's computer may answer again within the 1-15 minutes it is remembered not to.
it("a person's read asks its folder with a call, never from memory; every other read from memory", async () => {
  const session = { ...request, cwd: '/work/proj', title: '', origin: 'terminal' as const, mtime: 1, transcriptPath: null }
  const call = vi.fn(async (): Promise<ExternalSessionAnswer> => ({ ...free, session }))
  const checkFolder = vi.fn(async (_: string): Promise<FolderAnswer> => 'not-answering')
  const checkFolderAgain = vi.fn(async (_: string): Promise<FolderAnswer> => 'folder')
  const inspect = createExternalInspector({ call, generation: () => 1, checkFolder, checkFolderAgain })
  expect(await inspect(request, undefined, true)).toEqual({ ...free, session, folder: 'folder' })
  expect(await inspect(request, '/work/proj', true)).toEqual({ ...free, session, folder: 'folder' })
  expect(checkFolderAgain.mock.calls).toEqual([['/work/proj'], ['/work/proj']])
  expect(checkFolder).not.toHaveBeenCalled()
  expect(await inspect(request)).toEqual({ ...free, session, folder: 'not-answering' })
  expect(checkFolder).toHaveBeenCalledExactlyOnceWith('/work/proj')
  expect(checkFolderAgain).toHaveBeenCalledTimes(2)
})
