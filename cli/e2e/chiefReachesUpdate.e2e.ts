/**
 * The first minute of this very morning, end to end with a real Pro (harness/realPro.ts): unplugged since the evening on an older image,
 * three things wait, and as it is plugged in the new image goes on first. Then Chief speaks.
 */
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { describe, expect, it, onTestFailed } from 'vitest'
import { StoryMind, asked, said } from './harness/chiefMind.js'
import { ChiefWorld, REAL_CLAUDE } from './harness/chiefWorld.js'
import { until } from './harness/daemon.js'
import { RealPro, type Clip } from './harness/realPro.js'
import { sha } from './harness/release.js'

const wait = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms))
const secs = (ms: number): string => (ms / 1_000).toFixed(1)
/** The firmware they have and the one that comes, each a program of its own (pro_sim.sh) and a version: `PRO_VERSIONS=0.1.6437-0.1.6441`. */
const { PRO_SIM_OLD, PRO_SIM_NEW, PRO_IMAGE, PRO_VERSIONS = '0.1.6418-0.1.6426' } = process.env
const [OLD, NEW] = PRO_VERSIONS.split('-') as [string, string]

describe.skipIf(!REAL_CLAUDE || !PRO_SIM_OLD || !PRO_SIM_NEW || !PRO_IMAGE)('Chief reaches out as the Pro is plugged in', () => {
  it('(2) three things waiting, the image first', async () => {
    const image = readFileSync(PRO_IMAGE!), facts: string[] = []
    let published = OLD, world: ChiefWorld | undefined, pro: RealPro | undefined
    const row = (line: string): void => { facts.push(line); pro?.note(`## ${line}`) }
    onTestFailed(() => { console.log(`${pro?.log.slice(-90).join('\n')}\n---- why\n${world?.why(12)}\n---- daemon\n${world?.log.split('\n').filter((line) => /chief|firmware|cable: (dial|open|closed)/i.test(line)).slice(-30).join('\n')}`) })
    const server = createServer((request, response) => {
      if (request.url!.startsWith('/app.bin')) response.end(image)
      else response.end(JSON.stringify({ 'harness-pro': { version: published, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/app.bin?${published}`, sha256: sha(image), size: image.length } }))
    })
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
    try {
      const story = new StoryMind([], [
        { when: /^yes, put/i, answer: (look) => [{ use: 'decide', input: { decision: asked(look), option: 'Yes', words: said(look) } }] },
      ])
      world = await ChiefWorld.start({ clock: true, before: (daemon) => {
        Object.assign(daemon.env, { CABLE_FW_DISABLE: 'false', CABLE_FW_MANIFEST_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}/firmware.json` })
      } })
      world.relay.mind = story.mind
      const w = world, ids: string[] = []
      for (const name of ['shop', 'site', 'docs']) ids.push(await w.agent(name))
      // The evening: the Pro is there on the old image, and then it is unplugged.
      const p = pro = await RealPro.open(w, { sim: PRO_SIM_OLD, version: OLD, images: { [NEW]: PRO_SIM_NEW! } })
      await p.plug()
      await until('the light', () => p.screen.page === 'chief' || null, 60_000, 50)
      await wait(1_500)
      await p.unplug()
      // The night: three agents ask.
      for (const [i, thing] of ['poster', 'gate', 'bench'].entries()) {
        story.brings.push({ when: `The ${thing} is ready`, open: { kind: 'ship', topic: `The ${thing}`, question: `Put the ${thing} up?`, options: ['Yes', 'Not yet'], spoken: `The ${thing} is ready. Put it up?` } })
        await w.says(ids[i]!, `The ${thing} is ready and every check passed. Should I put it up?`)
        await until(`the ${thing} to wait`, () => w.decisions().some((d) => d.question.includes(thing) && !d.how) || null, 60_000, 100)
      }
      published = NEW
      w.later(8 * 60 * 60_000)
      w.desk.window.send('message', { agentId: ids[2]!, content: 'Good morning.' })
      await w.given(ids[2]!, 'Good morning')
      // They plug it in.
      const at = Date.now(), had = p.heard.length
      const when = (what: string, is: () => boolean, ms: number): Promise<number> => until(what, () => is() ? Date.now() : null, ms, 20)
      await p.plug()
      const offered = await when('the image to be offered', () => p.frames.some((f) => f.at >= at && f.m.t === 'fw.offer'), 60_000)
      const shown = await when('the glass to show it', () => p.screen.page === 'ota', 10_000)
      const done = await when('the image to be over', () => p.frames.some((f) => f.at >= at && f.m.t === 'fw.done'), 120_000)
      const before = p.heard.slice(had).map(({ text }) => text)
      row(`plugged in on ${OLD}: the image is offered after ${secs(offered - at)} s, the glass shows it after ${secs(shown - at)} s, all of it is over the cable after ${secs(done - at)} s (the flash not counted); before and during it he says ${before.length ? before.join(' | ') : 'nothing'}`)
      const lit = await when('the light on the new image', () => p.version === NEW && p.screen.page === 'chief', 60_000)
      row(`it starts again with ${NEW}, and the light is on ${secs(lit - done)} s after the image`)
      const next = (n: number, ms = 40_000): Promise<Clip> => until('what he says', () => p.heard[n] ?? null, ms, 30)
      const first = await next(p.heard.length, 60_000)
      const listens = (): Promise<number> => until('the microphone', () => p.screen.mic ? Date.now() : null, 4_000, 10)
      row(`Chief begins ${secs(first.began - lit)} s after the light: "${first.text}", heard ${first.ok ? 'whole' : 'in part'}; microphone ${secs(await listens() - first.ended)} s after his last word`)
      await wait(400); await p.says('Yes.')
      for (const thing of ['first', 'second', 'third']) {
        const asks = await next(p.heard.length)
        row(`the ${thing}: "${asks.text}"`)
        const topic = ['poster', 'gate', 'bench'].findIndex((one) => asks.text.includes(one))
        if (topic < 0) break
        await listens(); await wait(400)
        await p.says(`Yes, put the ${['poster', 'gate', 'bench'][topic]} up.`)
        const saidAt = Date.now(), given = await w.given(ids[topic]!, 'put the', w.desk, 30_000)
        row(`its agent has "${given.split('\n')[0]!.slice(0, 50)}" ${secs(Date.now() - saidAt)} s after their last word`)
      }
      await wait(6_000)
      row(`then: ${p.heard.slice(-2).map(({ text }) => `"${text}"`).join(', ')}; still waiting: ${w.decisions().filter((d) => !d.how).length}`)
      expect(before).toEqual([])
    } finally {
      console.log(`TABLE (2)\n${facts.map((line) => `  - ${line}`).join('\n')}\n`)
      await pro?.close(); await world?.close(); server.close()
    }
  }, 420_000)

  it('(3) the cable is out in the middle of the image, twice: it goes over from the start, and the old one works until then', async () => {
    const image = readFileSync(PRO_IMAGE!)
    let world: ChiefWorld | undefined, pro: RealPro | undefined
    onTestFailed(() => { console.log(`${pro?.log.slice(-60).join('\n')}\n---- daemon\n${world?.log.split('\n').filter((line) => /firmware|cable: (dial|open|closed)/i.test(line)).slice(-20).join('\n')}`) })
    const server = createServer((request, response) => {
      if (request.url!.startsWith('/app.bin')) response.end(image)
      else response.end(JSON.stringify({ 'harness-pro': { version: NEW, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/app.bin?${NEW}`, sha256: sha(image), size: image.length } }))
    })
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
    try {
      const w = world = await ChiefWorld.start({ before: (daemon) => { Object.assign(daemon.env, { CABLE_FW_DISABLE: 'false', CABLE_FW_MANIFEST_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}/firmware.json` }) } })
      w.relay.mind = new StoryMind().mind
      const docs = await w.agent('docs'), p = pro = await RealPro.open(w, { sim: PRO_SIM_OLD, version: OLD, images: { [NEW]: PRO_SIM_NEW! } })
      for (const share of [0.3, 0.8]) {
        const at = Date.now()
        await p.plug()
        const chunks = (): number => p.frames.filter((f) => f.at >= at && /^fw\.(?:ack|progress)$/.test(f.m.t)).length
        await until('the image to be on its way', () => (p.screen.page === 'ota' || chunks() > 0) || null, 60_000, 5)
        await wait(share * 1_500)
        expect(p.version, 'over already').toBe(OLD)
        await p.unplug()
        await wait(1_500)
      }
      await p.plug()
      await until('the light on the new image', () => (p.version === NEW && p.screen.page === 'chief') || null, 120_000, 20)
      await wait(1_500)
      p.swipe('left')
      await until('LIVE', () => p.screen.page === 'live' || null, 10_000, 20)
      await wait(700)
      p.tapOn('follow', docs)
      await until('its microphone', () => p.screen.mic || null, 10_000, 10)
      await p.says('Is all of it there?')
      // Harness from before the open line takes it as a note, which a second press sends.
      if (p.screen.note) { await wait(300); p.tapOn('follow', docs) }
      expect(await w.given(docs, 'Is all of it there', w.desk, 20_000)).toContain('Is all of it there')
    } finally { await pro?.close(); await world?.close(); server.close() }
  }, 420_000)
})
