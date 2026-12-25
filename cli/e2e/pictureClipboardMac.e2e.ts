/**
 * Pictures from a Mac's general clipboard into real Claude Code and Codex, by the core's own code (#6162): the proof on
 * which a Mac says `keepFiles`. macClipboard.real.spec.ts has the write and "still ours?" on a pasteboard of its own; an
 * agent reads the general one alone. So this runs on GitHub's own Mac, whose clipboard is nobody's, and skips on any
 * other (harness/pictureAgents.ts): CLI end to end, its macOS job. No account, no key and no real model.
 */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, beforeEach, describe, expect, it, onTestFailed, onTestFinished, vi } from 'vitest'
import { copyOurs, installAgents, makePicture, nobodysMac, openAgent, pressPictureKey, startStranger, times, toolsLeft, type PictureAgent, type PictureEngine } from './harness/pictureAgents.js'

const TWO_RUNS = 10
/** When a stranger copies, in ms after the key; null: before it, once our own write is done. Over the whole second that a mark
 *  is waited for, as nobody knows when an agent on that Mac reads. */
const STRANGER_AT = [null, null, null, null, 0, 10, 20, 40, 60, 90, 130, 180, 250, 350, 500, 700]
/** One test's longest, and the last moment one may begin: with 17 minutes at the most, the job has room for its other files. */
const TEST_MS = 240_000, LAST_START_MS = 12 * 60_000

const spread = (all: number[]): string => {
  const sorted = [...all].sort((a, b) => a - b)
  return sorted.length ? `p50 ${Math.round(sorted[Math.floor(sorted.length / 2)]!)} ms, longest ${Math.round(sorted.at(-1)!)} ms` : 'none'
}

describe.runIf(process.platform === 'darwin' && nobodysMac())('pictures from a Mac\'s clipboard into a real agent', () => {
  const began = performance.now()
  let folder: string, commands: Record<PictureEngine, string[]>, message = 0

  beforeAll(async () => {
    folder = mkdtempSync(join(tmpdir(), 'pictures-'))
    commands = await installAgents(join(folder, 'agents'))
  }, 200_000)
  beforeEach(({ task }) => {
    if (performance.now() - began > LAST_START_MS) throw new Error('no time left in the job for this one')
    for (const list of Object.values(times)) list.length = 0
    onTestFinished(() => {
      console.log(`${task.suite!.name} · ${task.name}: a write ${spread(times.write)}; "still ours?" ${spread(times.stillOurs)}; a mark after its key ${spread(times.mark)}`)
    })
  })

  const words = () => `made-up message ${String(++message).padStart(3, '0')}`

  describe.each(['claude', 'codex'] as const)('%s', (engine) => {
    const opened = async (): Promise<PictureAgent> => {
      const agent = await openAgent(engine, commands)
      onTestFinished(() => agent.close())
      onTestFailed(() => { console.log(`---- ${engine}'s last screen\n${agent.seen}`) })
      return agent
    }

    it('two pictures arrive in their order', async () => {
      const agent = await opened()
      for (let run = 1; run <= TWO_RUNS; run++) {
        const two = [makePicture(folder), makePicture(folder)]
        expect(await agent.put(two.map(({ path }) => path)), `run ${run}`).toMatchObject({ end: 'taken', clean: true })
        expect(await agent.send(words()), `run ${run}`).toEqual(two.map(({ colour }) => colour))
      }
    }, TEST_MS)

    it.each(['a picture', 'words'] as const)('a stranger copies %s between the write and the mark: never taken for ours', async (what) => {
      const theirs = makePicture(folder), stranger = await startStranger(theirs.path)
      onTestFinished(() => stranger.leaves())
      const agent = await opened(), came: string[] = []
      for (const [run, at] of STRANGER_AT.entries()) {
        const ours = makePicture(folder), copies: Array<Promise<void>> = []
        const { end } = await agent.put([ours.path], async (press) => {
          if (at === null) await stranger.copies(what)
          await press()
          if (at !== null) copies.push(new Promise<void>((resolve) => { setTimeout(resolve, at) }).then(() => stranger.copies(what)))
        })
        await Promise.all(copies)
        const sent = await agent.send(words())
        came.push(`${at ?? 'before'}: ${end}, ${sent.map((colour) => colour === ours.colour ? 'ours' : colour === theirs.colour ? 'theirs' : colour).join(' ') || 'none'}`)
        const said = `run ${run + 1}, ${came.at(-1)}`
        if (end === 'taken') expect(sent, said).toEqual([ours.colour])
        else expect(end, said).toBe('not_ours')
        if (at === null) expect(end, said).toBe('not_ours')
      }
      console.log(`${engine} · a stranger copies ${what}, by the ms after the key: ${came.join(' · ')}`)
      // Their picture was there to be taken, or none of this proves anything.
      if (what === 'a picture') expect(came.filter((run) => run.endsWith('theirs')).length).toBeGreaterThan(0)
    }, TEST_MS)

    it('the terminal\'s picture key puts one in, and leaves no tool behind', async () => {
      const agent = await opened(), picture = makePicture(folder)
      // Somebody else's on it first, so that what comes is what the key wrote.
      const before = await copyOurs(makePicture(folder).path)
      expect(before.state).toBe('written')
      if (before.state === 'written') before.done()
      expect(await pressPictureKey(agent, picture.path)).toMatchObject({ type: 'terminal_paste_image_result', payload: { outcome: 'clipboard' } })
      await vi.waitFor(async () => { expect((await agent.look()).box?.marks).toHaveLength(1) }, { timeout: 10_000, interval: 100 })
      expect(await agent.send(words())).toEqual([picture.colour])
      await vi.waitFor(async () => { expect(await toolsLeft()).toEqual([]) }, { timeout: 5_000, interval: 100 })
    }, TEST_MS)
  })
})
