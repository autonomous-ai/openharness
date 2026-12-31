/**
 * The first minute of a morning: Harness was brought up to date in the night, two things wait, an order has ended, and the Pro that is
 * plugged in is offered a new image as it greets. It goes over first, and the first words come after it, once and whole. Nothing that
 * nobody could hear counts as said: not where the image is refused, stands still, or the cable is taken out in the middle of it.
 *
 * `CHIEF_UPDATE=<file>` keeps what was heard, and when.
 */
import { execFile } from 'node:child_process'
import { appendFileSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterAll, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import { StoryMind } from './harness/chiefMind.js'
import { ChiefPro, MACS } from './harness/chiefPro.js'
import { ChiefWorld, REAL_CLAUDE } from './harness/chiefWorld.js'
import { CLI_ROOT, until } from './harness/daemon.js'
import { atVersion, sha } from './harness/release.js'

const HOUR = 60 * 60_000
/** An image as its header says it: an ESP32-P4's (18), its version and product. Of a size that takes the flash about five seconds. */
function app(version: string, inside = version): { version: string; image: Buffer } {
  const image = Buffer.alloc(400_000)
  image[0] = 0xe9
  image[12] = 18
  Buffer.from('3254cdab', 'hex').copy(image, 0x20)
  image.write(inside, 0x30, 'latin1')
  image.write('harness_pro', 0x50, 'latin1')
  image.write('chief.say', 0x1000, 'latin1')
  return { version, image }
}

describe.skipIf(!REAL_CLAUDE)('An update as the Pro is plugged in', () => {
  let folder: string, server: Server, world: ChiefWorld, pro: ChiefPro, published = app('0.1.6418')
  const story = new StoryMind(), ids: string[] = []
  const note = (line: string): void => { if (process.env.CHIEF_UPDATE) appendFileSync(process.env.CHIEF_UPDATE, `${line}\n`) }
  /** What each build is, made once: only its version differs. */
  const buildOf = (version: string): string => {
    const own = join(folder, version)
    mkdirSync(own)
    writeFileSync(join(own, 'cli.js'), atVersion(readFileSync(join(folder, 'made', 'cli.js'), 'utf8'), '41.0.1', version), { mode: 0o755 })
    copyFileSync(join(folder, 'made', 'notify.mjs'), join(own, 'notify.mjs'))
    return join(own, 'cli.js')
  }
  /** A thing that waits, asked by [agent]. */
  const asks = async (agent: string, thing: string): Promise<void> => {
    story.brings.push({ when: `The ${thing} is ready`, open: { kind: 'ship', topic: `The ${thing}`, question: `Put the ${thing} up?`, options: ['Yes', 'Not yet'], spoken: `The ${thing} is ready. Put it up?` } })
    await world.goesOn(agent, `The ${thing} is ready and every check passed. Should I put it up?`)
    await until(`the ${thing} to wait`, () => world.decisions().some((d) => d.question.includes(thing) && !d.how) || null, 60_000, 100)
  }
  /** They sit down in the morning, and write to an agent. */
  const sitsDown = async (): Promise<void> => {
    world.later(8 * HOUR)
    world.desk.window.send('message', { agentId: ids[2]!, content: 'Good morning.' })
    await world.given(ids[2]!, 'Good morning')
  }
  /** The talks that Chief wrote down as begun by itself. */
  const begun = (): Array<{ t: string; said: string }> => readFileSync(join(world.folder, 'talk.jsonl'), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)).filter((line) => line.began)
  const at = (type: string, from = 0): number[] => pro.dial.messages.flatMap((m, i) => m.t === type && pro.dial.arrivedAt[i]! >= from ? [pro.dial.arrivedAt[i]!] : [])
  const seconds = (ms: number): string => `${(ms / 1_000).toFixed(1)} s`
  /** The Pro goes on the cable, and what was heard from then on, once Chief has begun. */
  const plugs = async (): Promise<{ from: number; since: number; talks: number }> => {
    const from = Date.now(), since = pro.heard.length, talks = begun().length
    await world.plug({ pro })
    return { from, since, talks }
  }
  /** Its first words: once, whole, and written down as said that once. */
  const begins = async (since: number, talks: number): Promise<Awaited<ReturnType<ChiefPro['says']>>> => {
    const first = await pro.says(since, 60_000, 'Chief to say something')
    // Its line is written once it is known where they were, a moment after the first sound.
    await until('that talk to be written down', () => begun().length > talks || null, 5_000, 20)
    expect(begun().slice(talks).map(({ said }) => said)).toEqual([first.text.replace(/^\[\w+\] /, '')])
    expect([pro.refused, pro.broken]).toEqual([[], []])
    return first
  }
  const greetedBefore = (ms: number): number => at('welcome').findLast((one) => one < ms)!
  const tells = (what: string, from: number, since: number): void => {
    note(`== ${what}\ngreeted ${at('welcome', from).map((ms) => seconds(ms - from)).join(', ')} · offered ${at('fw.offer', from).map((ms) => seconds(ms - from)).join(', ') || 'nothing'} · runs ${pro.updates.at(-1) ?? 'the old one'}`)
    for (const one of pro.heard.slice(since)) note(`${seconds(one.began - from)}: ${one.text}`)
    for (const { t, said } of begun().slice(-3)) note(`begun by ${t}: ${said}`)
    if (pro.refused.length) note(`refused: ${JSON.stringify(pro.refused.slice(-4))}`)
    if (pro.broken.length) note(`broken: ${pro.broken.join(' · ')}`)
  }

  beforeAll(async () => {
    folder = mkdtempSync(join(tmpdir(), 'chief-update-'))
    await promisify(execFile)(process.execPath, ['build-bundle.mjs', '--test-home'], { cwd: CLI_ROOT, env: { ...process.env, ADAPTER_VERSION: '41.0.1', BUNDLE_OUT_DIR: join(folder, 'made') } })
    server = createServer((request, response) => {
      const { version, image } = published
      if (request.url!.startsWith('/app.bin')) response.end(image)
      else response.end(JSON.stringify({ 'harness-pro': { version, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/app.bin?${version}`, sha256: sha(image), size: image.length } }))
    })
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
    world = await ChiefWorld.start({ clock: true, build: buildOf('0.9.9-dev.1'), before: (daemon) => {
      Object.assign(daemon.env, { CABLE_FW_DISABLE: 'false', CABLE_FW_MANIFEST_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}/firmware.json` })
    } })
    world.relay.mind = story.mind
    for (const name of ['shop', 'site', 'docs']) ids.push(await world.agent(name))
    pro = await ChiefPro.open({ backend: world.backend, mac: MACS.updated, fw: '0.1.6418' })
    pro.flash.sliceMs = 60
  }, 300_000)
  afterAll(async () => {
    await pro?.close()
    await world?.close()
    server?.close()
    if (folder) rmSync(folder, { recursive: true, force: true })
  })

  it('goes over before Chief says a word, and what waited since the evening comes after it, once and whole', async () => {
    onTestFailed(() => { console.log(`${world.why(14)}\n---- daemon\n${world.log.split('\n').filter((line) => /chief|firmware|cable: dial/.test(line)).slice(-40).join('\n')}`) })
    // The evening: an order, whose end nobody hears of before the morning.
    await world.plug({ pro })
    story.comes.push({ when: 'use the new photo', done: 'yes', said: 'the new photo is there' })
    world.tell('Tell Shop to use the new photo.', pro)
    await world.given(ids[0]!, 'new photo')
    await pro.says(0)
    pro.hangUp()
    await world.unplug(pro)
    // The night. Harness is brought up to date first, with no Pro there.
    await world.daemon.stop()
    world.daemon['options'].scriptPath = buildOf('0.9.9-dev.2')
    await world.daemon.start()
    await world.reconnect()
    await asks(ids[1]!, 'poster')
    await asks(ids[2]!, 'gate')
    published = app('0.1.6423')
    await sitsDown()
    const { from, since, talks } = await plugs(), first = await begins(since, talks)
    tells('the image goes over', from, since)
    expect(pro.updates).toEqual(['0.1.6423'])
    expect(first.began - greetedBefore(first.began), 'from its greeting on the new image to the first word').toBeLessThan(4_000)
    expect(first.text).toMatch(/two/i)
    // And the talk goes on as always.
    await until('it to listen', () => pro.isListening || null, 15_000, 20)
    const next = pro.heard.length
    world.tell('Yes.', pro)
    expect((await pro.says(next)).text).toMatch(/poster/i)
    pro.hangUp()
    await world.unplug(pro)
  }, 300_000)

  // Another thing waits each morning, and the Pro is on the image of the first.
  it('is refused: Chief speaks on the old one a few seconds after that, and is not cut off by the next', async () => {
    await asks(ids[0]!, 'bench')
    published = app('0.1.6424', '0.1.6400')
    await sitsDown()
    const { from, since, talks } = await plugs(), first = await begins(since, talks)
    tells('it is refused', from, since)
    expect(pro.refusedUpdates).toEqual(['image version does not match offer'])
    expect(first.began - pro.refusedAt, 'from the refusal to the first word').toBeLessThan(4_000)
    // It greets every fifteen seconds, and each time an image would be there.
    await until('it to greet once more', () => at('welcome', first.began).length > 1 || null, 40_000, 100)
    expect([at('fw.offer', from).length, pro.broken]).toEqual([1, []])
    pro.hangUp()
    await world.unplug(pro)
  }, 120_000)

  it('stands still: Chief speaks on the old one a few seconds after that is given up', async () => {
    await asks(ids[1]!, 'kite')
    published = app('0.1.6425')
    pro.flash.stopsAt = 100_000
    await sitsDown()
    const { from, since, talks } = await plugs(), first = await begins(since, talks)
    tells('it stands still', from, since)
    expect(first.began - at('fw.offer', from)[0]!, 'the half minute it is waited for, and the first word').toBeLessThan(36_000)
    pro.hangUp()
    await world.unplug(pro)
    pro.flash.stopsAt = Infinity
  }, 120_000)

  it('is cut off as they take the cable out: it goes over from the start, and the first words come after it', async () => {
    await asks(ids[2]!, 'drum')
    await sitsDown()
    const { from, since, talks } = await plugs()
    await until('half of it', () => pro.isUpdating > 150_000 || null, 15_000, 10)
    await world.unplug(pro)
    expect([pro.heard.length, begun().length]).toEqual([since, talks])
    await world.plug({ pro })
    const first = await begins(since, talks)
    tells('they take the cable out', from, since)
    expect(pro.updates.at(-1)).toBe('0.1.6425')
    expect(first.began - greetedBefore(first.began)).toBeLessThan(4_000)
  }, 120_000)

  // The computer is brought up to date while the image is still on its way to the Pro, which stays on the cable.
  it('is cut off as Harness starts again: it goes over from the start, and the first words come after it', async () => {
    onTestFailed(() => { console.log(`---- daemon\n${world.log.split('\n').filter((line) => /firmware|cable: dial|chief\] ready/.test(line)).slice(-30).join('\n')}`) })
    // Else he comes with what the cable cut off, and the image waits for that.
    pro.hangUp()
    await world.unplug(pro)
    await asks(ids[0]!, 'horn')
    published = app('0.1.6426')
    await sitsDown()
    const { from, since, talks } = await plugs()
    await until('half of it', () => pro.isUpdating > 150_000 || null, 15_000, 10)
    await world.daemon.stop()
    expect([pro.heard.length, begun().length]).toEqual([since, talks])
    world.daemon['options'].scriptPath = buildOf('0.9.9-dev.3')
    await world.daemon.start()
    await world.reconnect()
    const first = await begins(since, talks)
    tells('Harness starts again in the middle of it', from, since)
    expect(pro.updates.at(-1)).toBe('0.1.6426')
    // A Chief that has just started gathers for twenty seconds what he comes with.
    expect(first.began - at('welcome', from).find((ms) => ms >= pro.updatedAt)!, 'from its first greeting on the new image').toBeLessThan(26_000)
  }, 180_000)
})
