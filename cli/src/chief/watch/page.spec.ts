import { appendFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { serve } from './serve.js'
import { chrome, openBrowser, type Browser } from './testing/browser.js'
import { makeSteps, type Made } from './testing/madeSteps.js'
import { openWatcher, type Watcher } from './watcher.js'

const path = chrome()

// In a real Chrome, as a person uses it. CI's computers without one run the rest.
describe.skipIf(!path)('the page', () => {
  let made: Made, watcher: Watcher, server: Awaited<ReturnType<typeof serve>>, page: Browser
  beforeAll(async () => {
    made = makeSteps({ count: 900, folder: mkdtempSync(join(tmpdir(), 'chief-page-')) })
    // What an agent wrote may be anything.
    made.steps.push({ id: 'evil', at: new Date().toISOString(), kind: 'message', agent: made.agents[0]!.id, title: 'checkout finished: <img src=x onerror="window.hurt=1">', in: '<script>window.hurt=1</script>\n<img src=x onerror="window.hurt=1">\n[a](javascript:window.hurt=1)' })
    append(made.steps.at(-1)!)
    watcher = openWatcher(made.folder)
    server = await serve(watcher)
    page = await openBrowser(path!)
    await page.size(1400, 900)
    await page.goto(server.url)
    await page.until("document.querySelector('#rows .row')")
  }, 60_000)
  afterAll(async () => { await page?.close(); await server?.close(); watcher?.close(); rmSync(made.folder, { recursive: true, force: true }) })
  const append = (step: object): void => appendFileSync(join(made.folder, 'steps', `${new Date().toISOString().slice(0, 10)}.jsonl`), `${JSON.stringify(step)}\n`)
  const text = (selector: string): Promise<string> => page.run(`document.querySelector(${JSON.stringify(selector)})?.innerText ?? ''`)
  const home = async (): Promise<void> => { await page.run("location.hash = '#agents'"); await page.until("document.querySelector('.agents .name')") }

  it('says how all stands, and folds the looks that left something alone', async () => {
    expect(await text('#now')).toMatch(/agents, 2 computers\n24/)
    // One is put off: it waits under its own name, and the head says the same.
    expect(await text('#now')).toMatch(/2 decisions wait for you\n+Delete the photos[^\n]* · 1 put off/)
    // As the Pro has them, with why each stands there and why Chief began no talk about it.
    expect(await text('#detail')).toMatch(/^Waits for you\s*in the Pro's order[^\n]*\n+Old photos\nphoto import\nDelete the photos[^\n]*\nthe agent stands still on it[^\n]*\nNo talk begun: they gave no answer when it was brought[\s\S]*Installer icon[\s\S]*Put off\n[\s\S]*until (\w+ )?\d\d:\d\d/)
    expect(await text('.row.fold')).toMatch(/Looked at \d+ agents?, nothing for you/)
    const count = (): Promise<number> => page.run("document.querySelectorAll('#rows .row').length")
    const folded = await count()
    await page.click('.row.fold')
    await page.until(`document.querySelectorAll('#rows .row').length > ${folded}`)
    await page.click('.row.fold')
    await page.until(`document.querySelectorAll('#rows .row').length === ${folded}`)
  })

  it('shows what was said apart from what was thought, its tone, what began on a pause, and why a look began again', async () => {
    expect(await text('.last')).toMatch(/You\n“What is going on with the French pages[\s\S]*Chief\nconcerned\n?“Nobody has said yet\./)
    await page.click('#kinds button', 'Talk')
    await page.click('#rows .row.conversation .open')
    await page.click('#rows .row.talk', 'began early')
    await page.until("document.querySelector('.began')")
    const detail = await text('#detail')
    expect(detail).toMatch(/It began on a pause[\s\S]*What it thought\n+They ask whether I run\.[\s\S]*What it said[\s\S]*cheerful\s*“I am, and all twenty four agents answer\.”/)
    expect(detail.slice(detail.indexOf('What it said'))).not.toMatch(/<say>|\[cheerful\]/)
    expect(await text('#rows')).not.toMatch(/<say>|\[cheerful\]/)
    await page.click('#rows .row.talk', 'dropped, they went on')
    await page.until("/they went on: what it made of it is dropped/.test(document.querySelector('.began')?.innerText)")
    await page.click('#kinds button', 'Looks')
    await page.click('#rows .row.look', '· again')
    await page.until("/It looks again\\. More was said to the agent/.test(document.querySelector('.began')?.innerText)")
    await page.click('#kinds button', 'All')
  })

  it('shows a talk as one block: who began it and why, each turn with its times, and how it ended', async () => {
    await page.until("document.querySelector('#rows .row.conversation') && document.querySelector('#rows .row.fold')")
    expect(await text('#rows .row.conversation')).toMatch(/You began: “Are you online\?”[\s\S]*4 turns, nobody spoke for 20 s[\s\S]*1:12 min/)
    await page.click('#rows .row.conversation', 'Chief began')
    await page.until("document.querySelector('.head h2')?.textContent === 'Chief began a talk'")
    expect(await text('#detail')).toMatch(/9 s\s+3 turns[\s\S]*Why it began[\s\S]*20 s passed with no other[\s\S]*Hey, got a minute\?[\s\S]*You · 1\.1 s\n+not now[\s\S]*heard after \d\.\d s\n+Okay, later\.[\s\S]*Over: they said later\./)
    // One that is on, and ends while it is watched.
    append({ id: 'on', at: new Date().toISOString(), kind: 'conversation', title: 'They began to talk', began: 'person', code: ['One tap on the light.'] })
    append({ id: 'on1', at: new Date().toISOString(), kind: 'heard', title: 'They said: hm', in: 'hm', ms: 400, talk: 'on', code: ['It was not meant for Chief: nothing is said.'] })
    await page.until("/In a talk you began \\d/.test(document.querySelector('#mind').innerText)")
    await page.run("document.querySelector('#rows').scrollTop = 0")
    await page.click('#rows .row.conversation', 'hm')
    await page.until("/It is on\\. The microphone is open/.test(document.querySelector('#detail').innerText) && /not meant for Chief/.test(document.querySelector('#detail').innerText)")
    append({ id: 'on', ended: 'goodbye', ms: 5_000 })
    await page.until("/Over: they said goodbye/.test(document.querySelector('#detail').innerText) && !/In a talk/.test(document.querySelector('#mind').innerText)")
    await home()
  })

  it('leads from "that was wrong" to the step where it went wrong, and takes the person\'s word for it', async () => {
    await page.click('#was-wrong')
    await page.until("document.activeElement?.id === 'note' && document.querySelector('.cause')")
    await page.type('docs links wrote that they go live on Thursday')
    await page.key('Enter')
    await page.until("/^Not told/.test(document.querySelector('.cause').innerText)")
    expect(await text('.cause')).toMatch(/docs links wrote of [^\n]*“thursday”[^\n]*it was not given that/)
    await page.click('.cause .link', 'Show the step')
    await page.until("/French pages go live on Thursday/.test(document.querySelector('.head h2')?.innerText)")
    await page.run('history.back()')
    await page.click('.choose .chip', 'Late')
    await page.until("/^Late · as you say/.test(document.querySelector('.cause').innerText)")
    await page.click('.choose .chip', 'Not told')
    await page.until("/^Not told · as you say/.test(document.querySelector('.cause').innerText)")
    await page.click('#now button', 'Marks')
    await page.until("/Not told: “docs links wrote/.test(document.querySelector('.list .note')?.innerText)")
    // Taken back, for what follows.
    await page.click('.list .row')
    await page.click('#right')
    await page.until("document.querySelector('#right[aria-pressed=true]') && !document.querySelector('.cause')")
    await home()
  })

  it('is alive at the top: what it looks at, that it listens, its answer, and the last thing said with the time it took', async () => {
    expect(await text('#mind')).toMatch(/Thinking about[\s\S]*Last said[\s\S]*You\n“[\s\S]*Chief\n[\s\S]*“[\s\S]*You heard it after \d+\.\d s: /)
    const soon = (ms = 0): string => new Date(Date.now() - ms).toISOString()
    append({ id: 'l1', at: soon(), kind: 'look', title: 'Looking at checkout', agent: 'agent-0' })
    append({ id: 'l2', at: soon(), kind: 'look', title: 'Looking at banner', agent: 'agent-19' })
    append({ id: 'mic', at: soon(), kind: 'heard', title: 'Listening' })
    await page.until("/checkout and banner/.test(document.querySelector('.doing').innerText) && /Listening \\d/.test(document.querySelector('.last').innerText)")
    append({ id: 'mic', title: 'They said: are you online', in: 'are you online', ms: 1_500, spent: [{ what: 'They spoke', ms: 1_000 }, { what: 'Their words made out', ms: 500 }] })
    await page.until("/are you online[\\s\\S]*Thinking of an answer/.test(document.querySelector('.last').innerText)")
    append({ id: 'said', at: soon(-1_500), kind: 'said', title: 'Said: Yes, all of it runs.', in: 'Yes, all of it runs.', from: ['mic'] })
    await page.until("/its voice is being made/i.test(document.querySelector('#mind').innerText)")
    append({ id: 'said', spent: [{ what: 'Its voice made', ms: 700 }, { what: 'Sent to the Pro', ms: 100 }] })
    await page.until("/It says it now/.test(document.querySelector('#mind').innerText)")
    append({ id: 'said', ms: 2_000 })
    for (const id of ['l1', 'l2']) append({ id, title: 'Looked', ms: 900, runs: [{ out: '{"bring":false,"why":"It is done."}', ms: 900 }] })
    await page.until("/Nothing this moment/.test(document.querySelector('.doing').innerText) && /You heard it after/.test(document.querySelector('.took').innerText)")
    await page.click('.last .chief .link')
    await page.until("[...document.querySelectorAll('#detail h3')].some((one) => one.textContent.startsWith('Where the time went'))")
    expect(await text('.times')).toMatch(/Your words made out\n+0\.5 s[\s\S]*Its voice made\n+0\.7 s/)
    await home()
  })

  it('opens a decision, its story, a look in it with the three answers side by side, and goes back', async () => {
    await page.click('#rows .row.decision')
    await page.click('.acts button', 'Story of')
    await page.until("document.querySelectorAll('.story > li').length > 3")
    expect(await text('.story')).toMatch(/Looked at .*: 3 of 3 would bring it/)
    await page.click('.story .look .link')
    await page.until("document.querySelector('.compare')")
    expect(await page.run("[...document.querySelectorAll('#detail .part h3')].map((one) => one.firstChild.textContent)")).toEqual(['What went in', 'What it thought', 'What it wrote', 'What code did with it', 'Before and after'])
    expect(await page.run("[...document.querySelectorAll('.compare .verdict')].map((one) => one.textContent)")).toEqual(['Bring it', 'Bring it', 'Bring it'])
    expect(await page.run("[...document.querySelectorAll('.compare .differs th')].map((one) => one.textContent)")).toEqual(['Options', 'Kind'])
    await page.run('history.back()')
    await page.until("document.querySelector('.story')")
  })

  it('says for an agent why it was not brought', async () => {
    await home()
    await page.click('.agents button.left')
    await page.until("document.querySelector('.big-why')")
    expect(await text('.big-why')).toMatch(/of \d looks? would bring it/)
    expect(await text('#detail')).toContain('Its last words')
  })

  it('keeps Right and Wrong with a note, and lists them', async () => {
    await page.click('#kinds button', 'Looks')
    await page.until("document.querySelector('#rows .row.look')")
    await page.click('#rows .row.look')
    await page.click('#wrong')
    await page.until("document.activeElement?.id === 'note'")
    await page.type('it was settled elsewhere')
    await page.key('Enter')
    await page.until("document.querySelector('.acts [role=status]')?.textContent === 'Kept'")
    await expect.poll(() => readFileSync(join(made.folder, 'marks.jsonl'), 'utf8')).toContain('it was settled elsewhere')
    await page.click('#now button', 'Marks')
    await page.until("document.querySelector('.list .note')")
    expect(await text('#detail')).toMatch(/2 marks, 1 wrong[\s\S]*it was settled elsewhere/)
    await page.click('#kinds button', 'All')
  })

  it('finds by words and by agent, and shows all again', async () => {
    await page.click('#words')
    await page.type('zebra')
    await page.until("document.querySelector('#rows .empty h2')?.textContent === 'No step is like that'")
    await page.click('#rows .empty button', 'Show all')
    await page.until("document.querySelector('#rows .row.fold')")
    await page.run("(() => { const one = document.querySelector('#agent'); one.value = 'agent-3'; one.dispatchEvent(new Event('change')) })()")
    await page.until("document.querySelector('#rows .row') && !document.querySelector('#rows .fold')")
    await page.click('#kinds button', 'All')
    await page.run("(() => { const one = document.querySelector('#agent'); one.value = ''; one.dispatchEvent(new Event('change')) })()")
    await page.until("document.querySelector('#rows .row.fold')")
  })

  it('shows a step as it comes, and what is added to it in the place it is open', async () => {
    append({ id: 'live', at: new Date().toISOString(), kind: 'talk', title: 'Answering: what is new' })
    await page.click('#rows .row.under-way', 'Answering')
    await page.until("document.querySelector('.head h2')?.textContent.startsWith('Answering')")
    append({ id: 'live', title: 'Answered: Two are done.', ms: 1_200, runs: [{ out: 'Two are done.', ms: 1_200 }] })
    await page.until("document.querySelector('.head h2')?.textContent.startsWith('Answered') && document.querySelector('#rows [data-step=live]').textContent.includes('Answered')")
  })

  it('never runs what an agent wrote', async () => {
    await page.run("location.hash = '#step/evil'")
    await page.until("document.querySelector('.head h2')?.textContent.includes('<img')")
    expect(await text('#detail')).toContain('<script>window.hurt=1</script>')
    expect(await page.run('window.hurt ?? null')).toBeNull()
  })

  it('works in a narrow window, one side at a time', async () => {
    await page.size(400, 800)
    await page.run("location.hash = ''")
    await page.until("document.querySelector('#stream').checkVisibility() && !document.querySelector('#detail').checkVisibility()")
    await page.click('#rows .row.decision')
    await page.until("document.querySelector('#detail').checkVisibility() && !document.querySelector('#stream').checkVisibility()")
    expect(await page.run('document.documentElement.scrollWidth <= innerWidth')).toBe(true)
    await page.click('.back')
    await page.until("document.querySelector('#stream').checkVisibility()")
    expect(page.errors).toEqual([])
  })

  it('says so when the command has ended, and goes on by itself where it was once it runs again', async () => {
    await page.size(1400, 900)
    await page.run("location.hash = '#marks'")
    await page.until("document.querySelector('.list .note')")
    const { port, secret } = server
    await server.close()
    await page.until("document.querySelector('#now h1').textContent === 'The monitor has ended'")
    // Another program takes the port, and the tab tells it nothing.
    const told: string[] = []
    const other = createServer((request, response) => { told.push(request.url ?? ''); response.writeHead(200).end('yes') })
    await new Promise<void>((done) => other.listen(port, '127.0.0.1', done))
    await expect.poll(() => told.length, { timeout: 8_000 }).toBeGreaterThan(0)
    await page.click('#now button', 'Agents')
    await page.run("location.hash = '#marks'")
    expect(told.join()).not.toContain(secret)
    other.closeAllConnections()
    await new Promise((done) => other.close(done))
    append({ id: 'meanwhile', at: new Date().toISOString(), kind: 'said', title: 'Said: meanwhile', in: 'meanwhile' })
    server = await serve(watcher, { port, secret })
    await page.until("document.querySelector('#now h1').textContent !== 'The monitor has ended' && document.querySelector('#rows [data-step=meanwhile]')")
    expect(await page.run('location.hash')).toBe('#marks')
  })
})
