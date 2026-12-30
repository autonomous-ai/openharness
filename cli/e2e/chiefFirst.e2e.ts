/**
 * The first hour of somebody new. Their agents were there long before Chief, thirty of them, Claude Code and Codex, with questions of three
 * days ago, of yesterday and of just now, some answered and most not. Then a Pro is plugged in for the first time. What Chief says first and
 * when, and what is on DECISIONS after ten minutes, is written down (`CHIEF_FIRST=<file>`), and held to what somebody new can bear. The
 * world of chief.e2e.ts, its clock moved on.
 *
 * `CHIEF_AGENTS=12`: with fewer of them. `CHIEF_COMPUTERS=2`: every other one is on a second computer of theirs.
 */
import { appendFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { StoryMind } from './harness/chiefMind.js'
import { ChiefWorld, REAL_CLAUDE } from './harness/chiefWorld.js'
import { until } from './harness/daemon.js'

const AGENTS = Number(process.env.CHIEF_AGENTS ?? 30), HAS_TWO = process.env.CHIEF_COMPUTERS === '2'
const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))
const MINUTE = 60_000, HOUR = 60 * MINUTE
const NAMES = ['api', 'web', 'login page', 'fix', 'test', 'price page', 'docs', '1', '2', 'photos', 'newsletter', 'search', 'app', 'backup', 'menu', 'kitchen', 'invoices', 'shop', 'map', 'radio', 'garden', 'poster', 'video', 'forms', 'mail', 'calendar', 'review', 'design', 'stock', 'old site']
/** When each last wrote, before the Pro came, and whether that asks something: by its place among ten. */
const AGES = [[72, true], [72, true], [70, true], [20, false], [20, true], [6, false], [3, true], [2, false], [1, true], [0.1, true]] as const

it.skipIf(!REAL_CLAUDE)(`the first hour of somebody new, whose ${AGENTS} agents were there before Chief`, async () => {
  const world = await ChiefWorld.start({ clock: true, isNew: true, second: HAS_TWO }), { pro } = world, story = new StoryMind(), from = Date.now()
  const lines: string[] = [], note = (line: string) => { const all = `${((Date.now() - from) / 1_000).toFixed(0)} s · ${line}`; lines.push(all); if (process.env.CHIEF_FIRST) appendFileSync(process.env.CHIEF_FIRST, `${all}\n`) }
  world.relay.mind = story.mind
  world.relay.whom = () => 0.95
  try {
    const all = NAMES.slice(0, AGENTS).map((name, i) => ({ name, engine: i % 3 === 2 ? 'codex' as const : 'claude' as const, hours: AGES[i % AGES.length]![0], asks: AGES[i % AGES.length]![1], thing: `card ${i + 1}`, id: '', desk: HAS_TWO && i % 2 ? world.second! : world.desk }))
    for (let i = 0; i < all.length; i += 3) await Promise.all(all.slice(i, i + 3).map(async (one) => { one.id = await world.agent(one.name, one.desk, one.engine) }))
    note(`${all.length} agents are there`)
    for (const { asks, thing } of all) if (asks) story.brings.push({ when: `The ${thing} is ready.`, open: { kind: 'ship', topic: thing.replace('c', 'C'), question: `Print the ${thing}?`, options: ['Yes, print it', 'Not yet'], spoken: `The ${thing} is ready. Print it?` } })
    // Oldest first, and the clock goes on in between.
    let ago = 73
    for (const hours of [...new Set(all.map((one) => one.hours))].sort((a, b) => b - a)) {
      world.later((ago - hours) * HOUR)
      ago = hours
      const those = all.filter((one) => one.hours === hours)
      for (let i = 0; i < those.length; i += 3) await Promise.all(those.slice(i, i + 3).map((one) => world.goesOn(one.id, one.asks ? `The ${one.thing} is ready. Should I print it?` : `The ${one.thing} is printed.`, one.desk)))
    }
    world.later(ago * HOUR)
    const asked = all.filter((one) => one.asks), old = asked.filter((one) => one.hours > 24)
    note(`${asked.length} of them asked something and were never answered, ${old.length} of those three days ago`)

    // They are there: a moment ago they typed to one that asks nothing.
    const theirs = all.find((one) => !one.asks)!
    theirs.desk.window.send('message', { agentId: theirs.id, content: 'Good morning.' })
    await sleep(2_000)
    const plugged = Date.now(), since = (at: number) => `${((at - plugged) / 1_000).toFixed(1)} s`
    await world.plug()
    note(`the light is Chief's ${since(Date.now())} after the first plug`)
    // They look at it for a while.
    let told = 0
    const listen = () => { for (; told < pro.heard.length; told++) note(`Chief${pro.heard[told]!.answer ? '' : ', by itself'}, ${since(pro.heard[told]!.began)} after the plug: ${pro.heard[told]!.text}`) }
    for (let at = 0; at < 150 && !pro.heard.length; at++) { await sleep(1_000); listen() }
    note(`on DECISIONS: ${pro.rows.length}: ${pro.rows.map(({ topic, agent }) => `${topic} (${agent})`).join(', ')}`)
    const first = pro.heard[0]
    // They ask for the first three: a yes, a no, one put off, and what comes after them.
    const given = () => all.reduce((sum, { id, desk }) => sum + world.allGiven(id, desk).length, 0), before = given()
    for (const words of ['The first three.', 'Yes.', 'Not yet.', 'Later.', 'What else?', 'Enough for now.']) {
      await until('to be heard', () => pro.isListening || !pro.talk || null, 15_000, 20)
      const from = pro.heard.length
      world.tell(words)
      await until('an answer', () => pro.heard.length > from || null, 12_000, 20).catch(() => {})
      await sleep(1_500)
      told = pro.heard.length
      note(`“${words}” → ${pro.heard.slice(from).map(({ text }) => `“${text}”`).join(' ') || 'nothing'}`)
    }
    expect(given() - before, 'answers that went to agents').toBe(2)
    pro.hangUp()
    for (let minute = 0; minute < 10; minute++) { world.later(MINUTE); pro.passes(MINUTE); if (minute % 3 === 0) pro.swipe(minute % 2 ? 'live' : 'light'); await sleep(2_000); listen() }
    note(`ten minutes later on DECISIONS: ${pro.rows.length}: ${pro.rows.map(({ topic }) => `${topic}, ${all.find((one) => one.thing === topic.toLowerCase())?.hours} h old`).join('; ')}`)
    const rows = pro.rows.map(({ topic }) => topic.toLowerCase())
    expect(first, 'nothing was said to somebody new in two minutes and a half').toBeDefined()
    for (const one of old) expect(rows, 'a question of three days ago').not.toContain(one.thing)
  } finally {
    console.log(lines.join('\n'))
    if (!lines.some((line) => line.includes('ten minutes later'))) console.log(`---- why\n${world.why(12)}\n---- log\n${world.log.split('\n').filter((line) => /\[chief\]|cable: chief/.test(line)).slice(-40).join('\n')}`)
    await world.close()
  }
}, 900_000)
