import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { serve } from './serve.js'
import { chrome, openBrowser, type Browser } from './testing/browser.js'
import { makeSteps, type Made } from './testing/madeSteps.js'
import { openTrace } from './store.js'
import { openWatcher, type Watcher } from './watcher.js'

const path = chrome()

// In a real Chrome, as a person uses it. CI's computers without one run the rest.
describe.skipIf(!path)('the page', () => {
  let made: Made, watcher: Watcher, server: Awaited<ReturnType<typeof serve>>, page: Browser
  beforeAll(async () => {
    made = makeSteps({ count: 900, folder: mkdtempSync(join(tmpdir(), 'chief-page-')) })
    watcher = openWatcher(made.folder)
    server = await serve(watcher)
    page = await openBrowser(path!)
    await page.size(1440, 900)
    await page.goto(server.url)
    await page.until("document.querySelectorAll('.event').length > 20")
  }, 60_000)
  afterAll(async () => { await page?.close(); await server?.close(); watcher?.close(); rmSync(made.folder, { recursive: true, force: true }) })
  const at = (back = 0): string => new Date(Date.now() - back).toISOString()
  const append = (...steps: object[]): void => { for (const step of steps) appendFileSync(join(made.folder, 'steps', `${at().slice(0, 10)}.jsonl`), `${JSON.stringify(step)}\n`) }
  const text = (selector: string): Promise<string> => page.run(`document.querySelector(${JSON.stringify(selector)})?.innerText ?? ''`)
  const is = (id: string): string => `.event[data-id="${id}"]`
  /** The three columns of an event, and until they read so. */
  const columns = (id: string): Promise<string[]> => page.run(`[...document.querySelectorAll('${is(id)} > .row > .cell')].map((one) => one.innerText)`)
  const reads = (id: string, shape: RegExp, column?: number): Promise<void> => page.until(`${shape}.test(${column === undefined ? `document.querySelector('${is(id)}')?.innerText` : `document.querySelectorAll('${is(id)} > .row > .cell')[${column}]?.innerText`})`)
  const marked = (): string => { const file = join(made.folder, 'marks.jsonl'); return existsSync(file) ? readFileSync(file, 'utf8') : '' }
  const top = (): Promise<void> => page.run("void (document.querySelector('#stream').scrollTop = 0)")
  const all = async (): Promise<void> => { await page.run("window.getSelection().removeAllRanges()"); await page.click('#which button', 'Everything'); await page.until("document.querySelectorAll('.event').length > 20 && document.querySelector('.event.quiet') && !document.querySelector('.about')"); await top() }
  const last = (kind: string, has: (step: Made['steps'][number]) => boolean = () => true): Made['steps'][number] => made.steps.findLast((step) => step.kind === kind && has(step))!
  const message = (id: string, agent: string, words: string): object => ({ id, at: at(), kind: 'message', title: '', agent, in: `#7 agent: ${words}`, code: ['It is looked at on its own now, three times side by side.'] })

  /** One that nobody looks at: no moment of it is under way. */
  const news = (id: string, agent: string, words: string): object => ({ ...message(id, agent, words), code: ['Someone wrote to it last, so its end is not looked at: it is news for the page.'] })

  it('shows a quiet event small and one that reached them in its three columns', async () => {
    expect(await text('#now')).toMatch(/^Following 24 agents on 2 computers/)
    const quiet = await page.run<{ height: number; line: number; text: string }>("(() => { const one = document.querySelector('.event.quiet .row'); return { height: one.clientHeight, line: parseFloat(getComputedStyle(one).lineHeight), text: one.innerText } })()")
    expect(quiet.height).toBeLessThan(quiet.line * 3)
    expect(quiet.text).not.toMatch(/Nothing/)
    const decision = last('decision', (step) => step.title.startsWith('Opened')), look = made.steps.find((step) => step.id === decision.from![0])!
    const loud = is(look.from![0]!)
    await page.until(`document.querySelector('${loud}.loud.brought')`)
    expect(await columns(look.from![0]!)).toEqual([expect.stringMatching(/^[\w ]+\n+.*\?/), expect.stringMatching(/3 of 3 say you need to know/), expect.stringMatching(/^Brought to you\n+“.*”/)])
    // Side by side, not under one another.
    expect(await page.run(`new Set([...document.querySelectorAll('${loud} > .row > .cell')].map((one) => one.getBoundingClientRect().top)).size`)).toBe(1)
    // The headings stand over them.
    await page.until(`[...document.querySelectorAll('#heads span')].slice(1).map((one, i) => Math.round(one.getBoundingClientRect().left - document.querySelectorAll('${loud} > .row > .cell')[i].getBoundingClientRect().left)).join() === '0,0,0'`)
    await page.click('#which button', 'What reached you')
    await page.until("document.querySelector('.event') && !document.querySelector('.event.quiet')")
    await all()
  })

  it('has one strip with what waits, whose it is and for how long, and none where nothing waits', async () => {
    await page.until("/^2 decisions wait for you Delete the photos that are in the archive too\\? photo import, \\dm Ship the installer with the old icon\\? windows installer, \\dm$/.test(document.querySelector('#waits')?.innerText.replace(/\\s+/g, ' '))")
    const file = join(made.folder, 'decisions.jsonl'), had = readFileSync(file, 'utf8')
    writeFileSync(file, had.split('\n').filter((line) => !/"id":"w\d/.test(line)).join('\n'))
    await page.until("!document.querySelector('#waits').checkVisibility()")
    writeFileSync(file, had)
    await page.until("document.querySelector('#waits').checkVisibility()")
  })

  it('has on the row, with no click, each vote with its reason, the options with the pick and why, and Right and Wrong', async () => {
    const decision = last('decision', (step) => step.title.startsWith('Opened')), id = made.steps.find((step) => step.id === decision.from![0])!.from![0]!
    const [, thought, did] = await columns(id)
    expect(thought).toMatch(/^3 of 3 say you need to know · \d+(?:\.\d)? s\n+Yes\s+It asks for a release with a real date, and only you can weigh the sale\.\n+Yes\s+A release before a sale cannot be taken back quietly\.\n+Yes\s+The agent stopped and waits for a yes\.$/)
    expect(did).toMatch(/^Brought to you\n+“The [\w ]+ is ready\. Put it live today, or after the sale\?”\n+Today\s+After the sale · Chief would pick this\n+The old one carried the last sale\.\n+Right\s+Wrong$/)
    expect(await page.run('document.querySelector(".whole")')).toBeNull()
    // The word has the colour, its reason reads as the others do.
    expect(await page.run(`getComputedStyle(document.querySelector('${is(id)} .vote.yes span')).color === getComputedStyle(document.querySelector('${is(id)} .soft')).color`)).toBe(true)
    // One split, with one that gave no answer, and a decision that is not kept: what is known of it.
    append(message('split', 'agent-8', 'Shall I repaint the shed?'), { id: 'split-l', at: at(), kind: 'look', title: 'Looked', agent: 'agent-8', from: ['split'], ms: 900, runs: [{ ms: 900, out: '{"bring":true,"why":"The colour is yours."}' }, { ms: 900, out: '{"bring":true,"why":"It cannot be undone."}' }, { ms: 900, out: '{"bring":false,"why":"It could go on."}' }, { ms: 900, out: '', failed: 'timeout' }] },
      { id: 'split-d', at: at(), kind: 'decision', title: 'Opened d97 for storage: Repaint the shed?', agent: 'agent-8', from: ['split-l'] })
    await reads('split', /^2 of 3 say you need to know · 0\.9 s\n+Yes\s+The colour is yours\.\n+Yes\s+It cannot be undone\.\n+No\s+It could go on\.\n+No answer came\.$/, 1)
    expect((await columns('split'))[2]).toMatch(/^Brought to you\n+“Repaint the shed\?”\n+Right\s+Wrong$/)
    expect(await page.run(`getComputedStyle(document.querySelector('${is('split')}'), '').getPropertyValue('--c').trim() === getComputedStyle(document.documentElement).getPropertyValue('--you').trim()`)).toBe(true)
  })

  it('reads well what a Chief of an older Harness tells: no votes, no options, nobody named', async () => {
    await page.run(`told([{ id: 'older', at: new Date().toISOString(), in: { who: 'agent', agent: 'agent-4', name: 'docs links', text: 'Publish?' }, thoughts: [{ step: 'x', text: 'Only you know.', ms: 900, bring: [2, 3] }], did: [{ what: 'brought', text: 'Publish them?', step: 'x', at: new Date().toISOString() }], quiet: false, judged: 'x' }])`)
    expect(await columns('older')).toEqual(['docs links\n\nPublish?', expect.stringMatching(/^2 of 3 say you need to know · 0\.9 s\n+Only you know\.$/), expect.stringMatching(/^Brought to you\n+“Publish them\?”\n+Right\s+Wrong$/)])
    await page.run("(() => { events.get('older').element.remove(); events.delete('older') })()")
  })

  it('gives the whole words and the whole reason of a quiet event, across the two columns that are its own', async () => {
    const words = `I moved ${'one more small part of the long export and '.repeat(7)}all of it is pushed.`, why = `It reports ${'one more finished part and '.repeat(11)}asks nothing.`
    append(message('long', 'agent-8', words), { id: 'long-l', at: at(), kind: 'look', title: 'Looked', agent: 'agent-8', from: ['long'], ms: 900, runs: [1, 2, 3].map(() => ({ ms: 900, out: JSON.stringify({ bring: false, why }) })) })
    await reads('long', /asks nothing\.$/, 1)
    expect((await columns('long')).map((one) => one.replace(/\s+/g, ' '))).toEqual([`pricing page ${words}`, why])
    expect(await page.run(`[...document.querySelectorAll('${is('long')} .cell, ${is('long')} .cell *')].every((one) => (one.scrollWidth <= one.clientWidth + 1 && one.scrollHeight <= one.clientHeight + 1) || getComputedStyle(one).display === 'inline')`)).toBe(true)
    // To the end of the third column.
    expect(await page.run(`(() => { const its = document.querySelectorAll('${is('long')} > .row > .cell')[1].getBoundingClientRect(), third = document.querySelectorAll('#heads span')[3].getBoundingClientRect(); return its.right > third.left + 100 })()`)).toBe(true)
    // One that was not opened after all says why.
    append(message('same', 'agent-9', 'Shall I repaint it too?'), { id: 'same-l', at: at(), kind: 'look', title: 'Looked', agent: 'agent-9', from: ['same'], ms: 900, runs: [1, 2, 3].map(() => ({ ms: 900, out: '{"bring":true,"why":"The colour is yours."}' })) }, { id: 'same-d', at: at(), kind: 'decision', title: 'Not opened: the same is open for storage', agent: 'agent-9', from: ['same-l'] })
    await reads('same', /The colour is yours\.\s+The same is open for storage\.$/, 1)
    expect(await text('#stream')).not.toMatch(/^Nothing$/m)
  })

  it('has beside a quiet one all that was noted, in its own column, and no words where there is no reason', async () => {
    append(news('two', 'agent-8', 'Both are done.'), { id: 'two-l', at: at(), kind: 'look', title: 'Looked', agent: 'agent-8', from: ['two'], ms: 900, runs: [1, 2, 3].map(() => ({ ms: 900, out: '{"bring":true,"why":"The colour is yours."}' })) }, { id: 'two-d', at: at(), kind: 'decision', title: 'Not opened: the same is open for storage', agent: 'agent-8', from: ['two-l'] },
      { id: 'two-p', at: at(), kind: 'page', title: 'Wrote the page: shed', from: ['two-l'], in: 'The shed is red' }, { id: 'two-q', at: at(), kind: 'page', title: 'Wrote the page: fence', from: ['two-l'], in: 'The fence is up' }, { id: 'tapped', at: at(), kind: 'touch', title: 'Tapped the light' })
    await reads('two', /Shed: The shed is red\.\s+Fence: The fence is up\.$/, 2)
    expect(await page.run(`(() => { const [, thought, did] = [...document.querySelectorAll('${is('two')} > .row > .cell')].map((one) => one.getBoundingClientRect()); return did.top === thought.top && did.left >= thought.right })()`)).toBe(true)
    await reads('tapped', /You tapped the light/)
    expect(await text(is('tapped'))).not.toMatch(/Nothing/)
  })

  it('says on the row that one was taken back, and shows the thought that brought it', async () => {
    const vote = (bring: boolean, why: string): object => ({ ms: 900, out: JSON.stringify({ bring, why }) })
    append(message('back', 'agent-8', 'Shall I repaint the gate?'), { id: 'back-1', at: at(), kind: 'look', title: 'Looked', agent: 'agent-8', from: ['back'], ms: 900, runs: [vote(true, 'The colour is yours.'), vote(false, 'It could go on.')] }, { id: 'back-2', at: at(), kind: 'look', title: 'Looked', agent: 'agent-8', from: ['back', 'back-1'], ms: 900, runs: [vote(true, 'It stopped.')] },
      { id: 'back-d', at: at(), kind: 'decision', title: 'Opened d96 for storage: Repaint the gate?', agent: 'agent-8', from: ['back-2'] }, { id: 'back-e', at: at(), kind: 'decision', title: 'Took d96 back: it is settled already', agent: 'agent-8', from: ['back-2'] })
    await reads('back', /“Repaint the gate\?”\n+Taken back: It is settled already\.\n+Right\s+Wrong$/, 2)
    expect((await columns('back'))[1]).toMatch(/^2 of 3 say you need to know · 1\.8 s\n+Yes\s+The colour is yours\.\n+No\s+It could go on\.\n+Yes\s+It stopped\.$/)
  })

  it('says at its top that the model is slow, or does not answer, and only while it is so', async () => {
    const pace = (is: object | null): void => writeFileSync(join(made.folder, 'pace.json'), JSON.stringify({ pace: is, calls: [] }))
    expect(await text('#now .model')).toBe('')
    pace({ is: 'slow', since: at(60_000), what: 'first', now: 4_020, usual: 480 })
    await page.until("document.querySelector('#now .model')?.innerText === 'The model is slow: first words after 4 s, usually 0.5.'")
    // Beside what waits for them, not in its place.
    expect(await text('#waits')).toMatch(/^2 decisions wait for you/)
    pace({ is: 'silent', since: new Date(2026, 11, 29, 13, 5).toISOString() })
    await page.until("document.querySelector('#now .model')?.innerText === 'The model does not answer. Since 13:05.'")
    pace(null)
    await page.until("!document.querySelector('#now .model')")
  })

  it('says at its top how far Chief looked back, and only while it does', async () => {
    const past = (is: object): void => writeFileSync(join(made.folder, 'past.json'), JSON.stringify({ pass: 1, machines: {}, ...is }))
    expect(await text('#now .back')).toBe('')
    past({ looked: 1_040 })
    await page.until("document.querySelector('#now .back')?.innerText === 'Looking back: 1,040 answers read'")
    // Beside what waits for them, and no alarm.
    expect(await text('#waits')).toMatch(/^2 decisions wait for you/)
    expect(await page.run("getComputedStyle(document.querySelector('#now .back')).color === getComputedStyle(document.querySelector('#now p')).color")).toBe(true)
    past({ looked: 6_600, isOver: true })
    await page.until("!document.querySelector('#now .back')")
  })

  it('opens an event in place under its own columns, and Esc closes it', async () => {
    const decision = last('decision', (step) => step.title.startsWith('Opened')), id = made.steps.find((step) => step.id === decision.from![0])!.from![0]!
    const next = await page.run<string>(`document.querySelector('${is(id)}').nextElementSibling.dataset.id`)
    await page.click(`${is(id)} > .row > .cell:nth-of-type(1) p`)
    await page.until(`document.querySelector('${is(id)} .whole h3')`)
    const lefts = await page.run<number[][]>(`['.row > *', '.whole > *'].map((some) => [...document.querySelectorAll('${is(id)} > ' + some)].map((one) => Math.round(one.getBoundingClientRect().left)))`)
    expect(lefts[1]).toEqual(lefts[0])
    const [, came, thought, did] = await page.run<string[]>(`[...document.querySelectorAll('${is(id)} .whole > *')].map((one) => one.innerText)`)
    expect(came).toMatch(/All it wrote[\s\S]*Production is untouched[\s\S]*All Chief was given/)
    expect(thought!.match(/Yes, bring it/g)).toHaveLength(3)
    expect(thought).toMatch(/Every word it thought/)
    expect(did).toMatch(/The decision[\s\S]*Chief would pick this[\s\S]*Rules that decided it/)
    // That stands on its row.
    expect(did).not.toMatch(/Was this right/)
    await page.key('Escape')
    await page.until("!document.querySelector('.whole')")
    expect(await page.run(`document.querySelector('${is(id)}').nextElementSibling.dataset.id`)).toBe(next)
    expect(await page.run('location.hash')).toBe('')
  })

  it('shows what was said apart from what was thought, without its tone, and nothing of a pause that was dropped', async () => {
    const [quick, slow] = [made.steps.find((step) => step.in === 'Are you online?')!.id, made.steps.find((step) => step.in?.startsWith('What is going on with the French'))!.id]
    expect(await columns(quick)).toEqual([expect.stringMatching(/^You\n+“Are you online\?”/), expect.stringMatching(/^They ask whether I run\./), expect.stringMatching(/^Said\n+“I am, and all twenty four agents answer\.”\n+\d\.\d s: heard 0\.5 s · thought \d\.\d s · voice 0\.8 s\n+Right\s+Wrong$/)])
    expect((await columns(quick))[1]).toBe('They ask whether I run.')
    expect(await text('#stream')).not.toMatch(/<say>|\[cheerful\]|Dropped/)
    await page.click(`${is(slow)} .time`)
    await page.until(`document.querySelector('${is(slow)} .whole h3')`)
    const whole = await text(`${is(slow)} .whole`)
    expect(whole).toMatch(/It came to this[\s\S]*Nobody has said yet\. Shall I ask docs links\?[\s\S]*Every word it thought/)
    expect(whole).toMatch(/6\.8 s from your last word to its first[\s\S]*To the model's first word\s+4\.3 s[\s\S]*Its voice made\s+0\.6 s/)
    await page.key('Escape')
  })

  it('says of an answer which part of the wait was slower than usual, in red and in words', async () => {
    const id = made.steps.find((step) => step.in === 'Are you online?')!.id
    await page.run(`(() => { const { event } = events.get('${id}'); told([{ ...event, took: [{ what: 'heard', ms: 300 }, { what: 'thought', ms: 5800, slow: true }, { what: 'voice', ms: 300 }] }]) })()`)
    expect((await columns(id))[2]).toMatch(/\n6\.4 s: heard 0\.3 s · thought 5\.8 s, slower than usual · voice 0\.3 s\n/)
    expect(await page.run(`(() => { const one = document.querySelector('${is(id)} .slow'), probe = document.createElement('i'); probe.style.color = 'var(--bad)'; document.body.append(probe); const red = getComputedStyle(probe).color; probe.remove(); return one.textContent === 'thought 5.8 s, slower than usual' && getComputedStyle(one).color === red })()`)).toBe(true)
    // As long as each part took.
    const [heard, thought] = await page.run<number[]>(`[...document.querySelectorAll('${is(id)} .bar i')].map((one) => one.getBoundingClientRect().width)`)
    expect(thought! / heard!).toBeGreaterThan(10)
  })

  it('says at its top that you just talked, and a click goes to its rows, from wherever the page is', async () => {
    append({ id: 'just', at: at(30_000), kind: 'conversation', title: 'They began to talk', began: 'person' },
      { id: 'just-h', at: at(29_000), kind: 'heard', title: 'They said: tell docs links to go on', in: 'tell docs links to go on', ms: 900, talk: 'just' },
      { id: 'just-x', at: at(28_000), kind: 'sent', title: 'Sent to docs links', in: 'Go on.', agent: 'agent-4', from: ['just-h'], talk: 'just', ms: 5 },
      { id: 'just-h2', at: at(20_000), kind: 'heard', title: 'They said: thank you', in: 'thank you', ms: 900, talk: 'just' })
    await page.until("/^You talked with Chief at \\d\\d:\\d\\d: 2 turns, 1 sent\\.$/.test(document.querySelector('#now .talked')?.innerText)")
    await page.click('#marks')
    await page.until("!document.querySelector('.event')")
    await page.click('#now .talked button')
    await page.until("(() => { const one = document.querySelector('[data-talk=just]')?.getBoundingClientRect(), top = document.querySelector('#stream').getBoundingClientRect(); return one && one.top >= top.top - 2 && one.top < top.bottom })()")
    append({ id: 'just', ended: 'silence', ms: 29_000 })
    await reads('just-h2', /It ended: nobody spoke for 20 s\./)
    await all()
  })

  it('draws one line down a talk: who began it and why, its rows together, and how it ended', async () => {
    const talk = made.steps.filter((step) => step.kind === 'conversation').find((step) => step.began === 'chief')!.id
    const rows = (id: string): Promise<string[]> => page.run(`[...document.querySelectorAll('.event')].map((one) => one.dataset.talk === '${id}' ? one.innerText : '').join('\\u0000').split(/\\u0000{2,}/).filter(Boolean)`)
    const [block, ...others] = await rows(talk)
    expect(others).toEqual([])
    expect(block).toMatch(/20 s passed with no other\./)
    expect(block).toMatch(/^It ended with a goodbye\.[\s\S]*“not now”[\s\S]*Got a minute\?|^It ended with a goodbye\.[\s\S]*“not now”[\s\S]*got a minute\?[\s\S]*Chief began$/)
    // One that is on: an agent stops in the middle of it, and its rows stay together above that.
    append({ id: 'on', at: at(), kind: 'conversation', title: '', began: 'person', code: ['they tapped the light'] }, { id: 'on1', at: at(), kind: 'heard', title: '', in: 'first words', ms: 1, talk: 'on' })
    await reads('on1', /You began/)
    append(news('between', 'agent-3', 'The export runs again.'))
    await page.until(`document.querySelector('.event').dataset.id === 'between'`)
    append({ id: 'on2', at: at(-1_000), kind: 'heard', title: '', in: 'second words', ms: 1, talk: 'on' })
    await page.until("[...document.querySelectorAll('.event')].slice(0, 3).map((one) => one.dataset.id).join() === 'on2,on1,between'")
    append({ id: 'on', ended: 'silence', ms: 5_000 })
    await reads('on2', /It ended: nobody spoke for 20 s\./)
    expect(await page.run(`getComputedStyle(document.querySelector('${is('on2')}'), '::before').width`)).toBe('3px')
  })

  it('asks what went wrong of what they mark wrong, and keeps their word for it', async () => {
    const id = made.steps.find((step) => step.in?.startsWith('What is going on with the French'))!.id
    await page.click(`${is(id)} .time`)
    await page.click(`${is(id)} .button.wrong`)
    await page.until("document.activeElement?.placeholder === 'Why?'")
    await page.type('docs links wrote that they go live on Thursday')
    await page.key('Enter')
    await expect.poll(() => marked(), { timeout: 8_000 }).toContain('docs links wrote')
    // News of it comes while they press the button: their click stands.
    const late = "[...document.querySelectorAll('.causes button')].find((one) => one.textContent === 'Too late')"
    await page.until(`${late} && document.querySelector('${is(id)} .judge [role=status]').textContent === 'Kept'`)
    const { x, y } = await page.run<{ x: number; y: number }>(`(() => { const one = ${late}; one.scrollIntoView({ block: 'center' }); const at = one.getBoundingClientRect(); return { x: at.x + at.width / 2, y: at.y + at.height / 2 } })()`)
    const mouse = (type: string): Promise<unknown> => page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 })
    await mouse('mousePressed')
    await page.run('(async () => { told([{ ...events.get(opened).event }]); await fill(opened) })()')
    await mouse('mouseReleased')
    await expect.poll(() => marked().trim().split('\n').at(-1), { timeout: 8_000 }).toMatch(/"note":"docs links wrote[^}]*"cause":\{[^}]*"what":"late","by":"person"|"what":"late"[^}]*"by":"person"/)
    await page.click(`${is(id)} .button.right`)
    await page.until("document.querySelector('.button.right[aria-pressed=true]') && !document.querySelector('.causes button')")
    await page.run('document.activeElement.blur()')
    await page.key('Escape')
  })

  it('keeps Right and Wrong with a note, and lists them', async () => {
    const id = last('look', (step) => step.title.startsWith('Looked at')).from![0]!
    // A quiet one has them where it is opened.
    expect(await page.run(`document.querySelector('${is(id)} .judge')`)).toBeNull()
    await page.click(`${is(id)} .time`)
    await page.click(`${is(id)} .button.wrong`)
    await page.until("document.activeElement?.placeholder === 'Why?'")
    await page.type('it was settled elsewhere')
    await page.key('Enter')
    await expect.poll(() => marked(), { timeout: 8_000 }).toContain('it was settled elsewhere')
    await page.click('#marks')
    await page.until("/it was settled elsewhere/.test(document.querySelector('#stream').innerText)")
    expect(await text('#stream')).toMatch(/You marked 2 steps\.[\s\S]*it was settled elsewhere[\s\S]*Right/)
    await page.click('.about .link', 'Back')
    await page.until("document.querySelectorAll('.event').length > 20")
  })

  it('has a note among the marks where they click there straight from writing it', async () => {
    const id = last('look', (step) => step.title.startsWith('Looked at')).from![0]!
    await page.click(`${is(id)} .time`)
    await page.click(`${is(id)} .judge input`)
    await page.type(', and said so')
    // As on a slow computer: the note is a while on its way.
    await page.run("void (window.was = ask, ask = (it) => it.mark ? new Promise((done) => setTimeout(done, 300)).then(() => was(it)) : was(it))")
    await page.click('#marks')
    await page.until("document.querySelector('#stream > .about')")
    expect(await text('#stream')).toContain(', and said so')
    await page.run('void (ask = was)')
    await page.click('.about .link', 'Back')
    await page.until("document.querySelectorAll('.event').length > 20")
  })

  it('says at the top of the marks how often Chief would have chosen as they did, and opens where it would not have', async () => {
    const file = join(made.folder, 'decisions.jsonl'), had = readFileSync(file, 'utf8'), HOUR = 3_600_000
    let n = 0
    /** One that they answered so many hours ago. [event]: what brought it is still kept. */
    const call = (hours: number, kind: string, question: string, pick: number, call: number | null, event = false): string => {
      const id = `k${++n}`, t = at(hours * HOUR), called = at(hours * HOUR - 60_000), one = { id, t, w: t, kind, agent: 'agent-4', machine: 'machine-1', message: 4, question, options: ['Yes', 'Not yet'], facts: [], spoken: question, pick, why: 'It is ready.', by: 'm' }
      appendFileSync(file, `${JSON.stringify(one)}\n${JSON.stringify({ ...one, w: called, call, words: 'as I say', how: 'said', called })}\n`)
      if (event) append({ ...message(`${id}-in`, 'agent-4', question), at: t }, { id: `${id}-open`, at: t, kind: 'decision', title: `Opened ${id}: ${question}`, agent: 'agent-4', decision: id, from: [`${id}-in`] })
      return `${id}-in`
    }
    /** The marks, once they say this. */
    const says = (shape: RegExp): Promise<void> => expect.poll(async () => { await marked(); return text('#stream') }, { timeout: 10_000 }).toMatch(shape)
    /** They click, and what that asked for stands there. Clicked again before that, the page drops the answer to the first: on a busy computer none was ever shown. */
    const marked = async (): Promise<void> => {
      await page.run("document.querySelector('#stream').append(Object.assign(document.createElement('i'), { id: 'before' }))")
      await page.click('#marks')
      await page.until("!document.querySelector('#before') && document.querySelector('#stream > .about')")
    }

    await says(/^(?:You marked|Nothing is marked)/)
    for (let i = 0; i < 6; i++) call(400 + i, 'ship', `Merge part ${i}?`, 0, 0)
    await says(/^Too few calls yet to say how well Chief knows you: 6\.\n/)
    expect(await text('.knows')).toBe('')
    for (let i = 0; i < 3; i++) call(300 + i, 'design', `Draw part ${i} anew?`, 1, 1)
    call(290, 'design', '<b>Round</b> or square?', 0, 1)
    const late = call(0.2, 'ship', 'Publish the winter menu?', 1, 0, true)
    // One of this morning, far below what is loaded.
    const early = made.decisions[0]!, { call: _, how: __, words: ___, called: ____, ...open } = early, brought = made.steps.find((step) => step.decision === early.id)!, from = made.steps.find((step) => step.id === brought.from![0])!.from![0]!, answered = new Date(Date.parse(early.t) + 60_000).toISOString()
    appendFileSync(file, `${JSON.stringify({ ...open, kind: 'spend', pick: 0, w: early.t })}\n${JSON.stringify({ ...open, kind: 'spend', pick: 0, call: 1, how: 'said', called: answered, w: answered })}\n`)
    call(100, 'ship', 'How is it called?', 0, null)
    await says(/^Chief would have chosen as you did in 9 of 12 calls, and in 7 of the last 10\.\n+merge or wait: 6 of 7\s+how it looks: 3 of 4\s+what to pay for: 0 of 1\n+1 more you answered in words of your own: that counts as neither\.\n+Where it would have chosen otherwise\n/)
    const rows = await page.run<string[]>("[...document.querySelectorAll('.day ~ .event')].slice(0, 3).map((one) => one.innerText.replace(/\\s+/g, ' ').replace(/^\\S+ \\S+ /, ''))")
    expect(rows).toEqual(['Publish the winter menu? Chief: Not yet You: Yes', `${early.question} Chief: ${early.options[0]} You: ${early.options[1]}`, '<b>Round</b> or square? Chief: Yes You: Not yet'])

    // What brought it opens among all the others, where they see it.
    await page.click('.row', 'Publish the winter menu?')
    await page.until(`document.querySelector('${is(late)} .whole .choice')`)
    expect(await page.run(`(() => { const { top, bottom } = document.querySelector('${is(late)}').getBoundingClientRect(); return { isSeen: bottom > 0 && top < innerHeight, isAmong: document.querySelectorAll('.event').length > 20, isMarks: !!document.querySelector('.knows') } })()`)).toEqual({ isSeen: true, isAmong: true, isMarks: false })
    // One that is older than what is loaded stands alone.
    await marked()
    await page.click('.row', early.question)
    await page.until(`document.querySelector('${is(from)} .whole .choice')`)
    expect(await page.run("[document.querySelectorAll('.event').length, document.querySelector('.about').innerText]")).toEqual([1, 'One earlier event. Show everything'])
    await page.click('.about .link', 'Show everything')
    await page.until("document.querySelectorAll('.event').length > 20")
    // One whose steps are gone says what it was, and is no button.
    await marked()
    await page.click('.row', 'or square?')
    expect(await page.run("[...document.querySelectorAll('.row.still')].map((one) => !!one.querySelector('button'))")).toEqual([false])
    expect(await text('.knows')).toMatch(/^Chief would/)
    writeFileSync(file, had)
    await all()
  })

  it('stays where they went when the marks come late', async () => {
    await page.run("void (window.specFetch = fetch, window.fetch = async (...asked) => { if (/\"known\"/.test(asked[1]?.body)) await new Promise((go) => { window.specGo = go }); const answer = await specFetch(...asked); window.specCame = asked[1]?.body; return answer })")
    await page.click('#marks')
    await page.until('window.specGo')
    await page.click('#which button', 'Everything')
    await page.until("document.querySelectorAll('.event').length > 20")
    await page.run('specGo()')
    await page.until("/known/.test(window.specCame)")
    await page.run('new Promise((done) => setTimeout(done, 100)).then(() => { window.fetch = specFetch })')
    expect(await page.run("[document.querySelectorAll('.event').length > 20, !!document.querySelector('.about')]")).toEqual([true, false])
  })

  it('is alive: it is read, the words of its thought run in the row, it speaks, and what it did stands there', async () => {
    await top()
    append(message('live', 'agent-4', 'Shall I publish the French pages?'))
    await reads('live', /Reading it|Thinking/, 1)
    const trace = openTrace(made.folder, () => {})
    append({ id: 'l1', at: at(), kind: 'look', title: 'Looking', agent: 'agent-4', from: ['live'], in: 'x' })
    await page.until("/Reading docs links/.test(document.querySelector('#now').innerText)")
    let soFar = ''
    await expect.poll(async () => { trace.words?.('l1')?.(soFar += 'They must weigh the date. '); return (await columns('live'))[1] }, { timeout: 8_000, interval: 300 }).toMatch(/Thinking \d+ s\n+[\s\S]*They must weigh the date\./)
    // The last of it is what is seen, once it is more than its three lines.
    await expect.poll(async () => { trace.words?.('l1')?.(soFar += 'They must weigh the date. '); return page.run(`(() => { const box = document.querySelector('${is('live')} .writes'), words = box.firstElementChild; return words.offsetHeight > box.clientHeight + 20 && Math.abs(words.getBoundingClientRect().bottom - box.getBoundingClientRect().bottom) < 2 })()`) }, { timeout: 8_000, interval: 300 }).toBe(true)
    await trace.close()
    append({ id: 'l1', title: 'Looked', ms: 900, runs: [1, 2, 3].map(() => ({ out: '{"bring":true,"why":"Only you know the date."}', ms: 900 })) })
    append({ id: 'l2', at: at(), kind: 'decision', title: 'Opened d99 for docs links: Publish the French pages?', agent: 'agent-4', from: ['l1'] })
    await reads('live', /^3 of 3 say you need to know · 0\.9 s\n+Yes\s+Only you know the date\./, 1)
    expect((await columns('live'))[2]).toMatch(/^Brought to you\n+“Publish the French pages\?”\n+Right\s+Wrong$/)
    append({ id: 'mic', at: at(), kind: 'heard', title: 'Listening' })
    await page.until("/Listening to you/.test(document.querySelector('#now').innerText)")
    append({ id: 'mic', title: 'They said: are you there', in: 'are you there', ms: 900 }, { id: 'yes', at: at(), kind: 'said', title: 'Said: Yes.', in: 'Yes.', from: ['mic'] })
    await page.until("/Speaking to you/.test(document.querySelector('#now').innerText)")
    append({ id: 'yes', ms: 700 })
    await page.until(`!document.querySelector('${is('live')}.live, ${is('mic')}.live')`)
    expect(await columns('mic')).toEqual([expect.stringContaining('“are you there”'), expect.any(String), expect.stringMatching(/^Said\n+“Yes\.”\n+Right\s+Wrong$/)])
  })

  it('has what runs now on top of what is newer, a talk whole, and puts it in its place as it ends', async () => {
    await top()
    const start = Date.now(), at = (back = 0): string => new Date(start - back).toISOString()
    const first = (n: number): Promise<string> => page.run(`[...document.querySelectorAll('.event')].slice(0, ${n}).map((one) => one.dataset.id).join()`)
    append({ ...message('up', 'agent-4', 'Shall I print the French pages?'), at: at(3_000) }, { id: 'up-l', at: at(2_900), kind: 'look', title: 'Looking', agent: 'agent-4', from: ['up'], in: 'x' })
    await reads('up', /Thinking/, 1)
    append({ ...news('newer', 'agent-5', 'The lamps are on.'), at: at() }, { id: 'newer-l', at: at(), kind: 'look', title: 'Looked', agent: 'agent-5', from: ['newer'], ms: 1, runs: [{ ms: 1, out: '{"bring":false,"why":"It reports."}' }] })
    await reads('newer', /It reports\./, 1)
    expect(await first(2)).toBe('up,newer')
    expect(await page.run(`getComputedStyle(document.querySelector('${is('up')}')).getPropertyValue('--c').trim() === getComputedStyle(document.documentElement).getPropertyValue('--think').trim()`)).toBe(true)
    // One turn of a talk that is thought about has the turn before it with it.
    append({ id: 'tk', at: at(1_000), kind: 'conversation', title: '', began: 'person' }, { id: 'tk1', at: at(2_800), kind: 'heard', title: '', in: 'first words', ms: 1, talk: 'tk' }, { id: 'tk2', at: at(2_700), kind: 'heard', title: '', in: 'second words', ms: 1, talk: 'tk' }, { id: 'tk2-t', at: at(2_600), kind: 'talk', title: 'Answering', from: ['tk2'], in: 'x', talk: 'tk' })
    await reads('tk2', /Thinking/, 1)
    expect(await first(4)).toBe('tk2,tk1,up,newer')
    append({ id: 'up-l', title: 'Looked', ms: 900, runs: [{ out: '{"bring":false,"why":"It is settled."}', ms: 900 }] }, { id: 'tk2-t', title: 'Answered', ms: 9, runs: [{ out: '<say>Yes.</say>', ms: 9 }] }, { id: 'tk', ended: 'goodbye', ms: 9 })
    await page.until("[...document.querySelectorAll('.event')].map((one) => one.dataset.id).filter((id) => ['newer', 'tk2', 'tk1', 'up'].includes(id)).join() === 'newer,tk2,tk1,up'")
  })

  it('does not move a page that is scrolled down, and "4 new" goes to the top', async () => {
    await top()
    await page.run("void (document.querySelector('#stream').scrollTop = 700)")
    const seen = (): Promise<{ id: string; at: number }> => page.run("(() => { const top = document.querySelector('#stream').getBoundingClientRect().top, one = [...document.querySelectorAll('.event')].find((each) => each.getBoundingClientRect().top >= top); return { id: one.dataset.id, at: Math.round(one.getBoundingClientRect().top) } })()")
    const before = await seen()
    append(news('n1', 'agent-1', 'One is done here.'), news('n2', 'agent-2', 'Two is done here.'))
    await page.until("document.querySelector('#fresh')?.textContent === '2 new'")
    append(news('n3', 'agent-3', 'Three is done here.'), news('n4', 'agent-5', 'Four is done here.'))
    await page.until("document.querySelector('#fresh')?.textContent === '4 new' && document.querySelector('#fresh').checkVisibility()")
    const after = await seen()
    expect(after.id).toBe(before.id)
    // Rows are parts of a pixel high.
    expect(Math.abs(after.at - before.at)).toBeLessThanOrEqual(1)
    // One above them is thought about, grows, and ends in its place: nothing moves under their eyes.
    append({ id: 'n4-l', at: at(), kind: 'look', title: 'Looking', agent: 'agent-5', from: ['n4'], in: 'x' })
    await reads('n4', /Thinking/, 1)
    append({ id: 'n4-l', title: 'Looked', ms: 1, runs: [{ ms: 1, out: '{"bring":false,"why":"It reports."}' }] })
    await reads('n4', /It reports\./, 1)
    const then = await seen()
    expect([then.id, Math.abs(then.at - before.at) <= 1]).toEqual([before.id, true])
    await page.click('#fresh')
    await page.until("document.querySelector('#stream').scrollTop === 0 && !document.querySelector('#fresh').checkVisibility()")
    expect(await page.run("document.querySelector('.event').dataset.id")).toBe('n4')
  })

  it('shows only one agent, with why it stands where it does', async () => {
    await page.click(`${is('n2')} .name`)
    await page.until("document.querySelector('.about')")
    expect(await text('.about')).toMatch(/^photo import: [A-Z].+ Show every agent$/s)
    expect(new Set(await page.run<string[]>("[...document.querySelectorAll('.event .cell:nth-of-type(1) .name')].map((one) => one.innerText)"))).toEqual(new Set(['photo import']))
    await page.click('.about .link', 'Show every agent')
    await page.until("!document.querySelector('.about') && document.querySelectorAll('.event').length > 20")
  })

  it('finds by words, says when nothing is like that, and shows everything again', async () => {
    await page.click('#words')
    await page.type('zebra')
    await page.until("document.querySelector('.empty h2')?.textContent === 'Nothing here'")
    append(message('zebra', 'agent-6', 'A zebra crossed the page.'))
    await page.until(`document.querySelector('${is('zebra')}')`)
    expect(await page.run("document.querySelectorAll('.event').length")).toBe(1)
    await page.run("(() => { const one = document.querySelector('#words'); one.value = 'quagga'; one.dispatchEvent(new Event('input')) })()")
    await page.click('.empty .link', 'Show everything')
    await page.until("document.querySelectorAll('.event').length > 20 && document.querySelector('#words').value === ''")
    // Left before it looked: what they open next stays open.
    await page.run(`(() => { const one = document.querySelector('#words'); one.value = 'q'; one.dispatchEvent(new Event('input')); document.querySelector('#which button').click(); document.querySelector('.event .time').click(); setTimeout(() => { window.looked = true }, 600) })()`)
    await page.until("window.looked && document.querySelector('.whole h3')")
    await page.key('Escape')
    await page.until("!document.querySelector('.whole') && location.hash === ''")
  })

  it('never runs what an agent wrote', async () => {
    append({ id: 'evil', at: at(), kind: 'message', agent: 'agent-0', title: '', in: '#1 agent: <img src=x onerror="window.hurt=1"> is what I wrote here.\n<script>window.hurt=1</script>\n[a](javascript:window.hurt=1)' })
    await reads('evil', /<img src=x/, 0)
    await page.click(`${is('evil')} .time`)
    await page.until(`document.querySelector('${is('evil')} .whole h3')`)
    expect(await text(`${is('evil')} .whole`)).toContain('<script>window.hurt=1</script>')
    expect(await page.run('window.hurt ?? null')).toBeNull()
    await page.key('Escape')
  })

  it('shows what a model wrote in a vote, an option or a question as words, never as a page', async () => {
    const evil = '<img src=x onerror="window.hurt=2">'
    await page.run(`(() => { const evil = ${JSON.stringify(evil)}, day = new Date().toISOString()
      told([{ id: 'evil2', at: day, in: { who: 'agent', agent: 'agent-0', name: evil, text: evil }, thoughts: [{ step: 'x', text: evil, bring: [1, 1], votes: [{ yes: true, why: evil }] }], did: [{ what: 'brought', text: evil, step: 'x', at: day, choice: { options: [evil, 'No'], pick: 0, why: evil } }], quiet: false, judged: 'x' }])
      window.specNow = now; now = { ...now, waiting: [{ id: 'w', question: evil, t: day, agent: evil }] }; drawNow() })()`)
    expect((await text(is('evil2'))).split(evil).length - 1).toBe(6)
    expect((await text('#waits')).split(evil).length - 1).toBe(2)
    expect(await page.run("[window.hurt ?? null, document.querySelectorAll('img').length]")).toEqual([null, 0])
    await page.run("(() => { events.get('evil2').element.remove(); events.delete('evil2'); now = specNow; drawNow() })()")
  })

  it('loses nothing that comes while it goes from one view to another, and breaks over none of it', async () => {
    // The same news over and over, from the click until the other view stands.
    const goes = (how: string, id: string): Promise<void> => page.run(`(async () => { const { event } = events.values().next().value; ${how}; for (let i = 0; i < 40; i++) { told([{ ...event, id: '${id}', at: new Date().toISOString(), talk: undefined, in: { who: 'agent', agent: 'agent-4', name: 'docs links', text: 'It came meanwhile.' } }]); await new Promise((done) => setTimeout(done, 2)) } })()`)
    await goes("choose({ agent: 'agent-4' })", 'while-1')
    await reads('while-1', /It came meanwhile/)
    await goes('marks().then(() => choose({ agent: "" }))', 'while-2')
    await reads('while-2', /It came meanwhile/)
    // A click on Marks stands, also when more is loaded at that moment, as by a scroll.
    await page.run('(() => { document.querySelector("#marks").click(); void load(true) })()')
    await page.until("/^You marked|^Nothing is marked/m.test(document.querySelector('#stream').innerText)")
    expect(page.errors).toEqual([])
    await all()
  })

  it('takes what a model wrote for words, whatever it is, and reads a text no person would write', async () => {
    const evil = { innerHTML: '<a id="hurt" href="https://evil.example/">Sign in again</a><meta http-equiv="refresh" content="0;url=http://127.0.0.1:9/took">' }
    append({ id: 'hard', at: at(), kind: 'message', agent: 'agent-9', title: '', in: `#1 agent: Look at this.\n${'|'.repeat(20_000)}` },
      { id: 'hard1', at: at(), kind: 'look', title: 'Looked', agent: 'agent-9', from: ['hard'], ms: 1, runs: [{ ms: 1, out: JSON.stringify({ bring: false, why: evil }) }] },
      { id: 'empty', at: at(), kind: 'message', agent: 'agent-10', title: '', in: `#1 agent: It begins right here.${'\n'.repeat(200_000)}And it ends.` })
    await reads('empty', /It begins/, 0)
    for (const id of ['hard', 'empty']) {
      await page.click(`${is(id)} .time`)
      await page.until(`document.querySelector('${is(id)} .whole h3')`, 5_000)
      if (id === 'hard') expect(await text(`${is(id)} .whole`)).toContain('Sign in again')
      await page.key('Escape')
    }
    expect(await page.run('document.querySelector("#hurt")')).toBeNull()
    expect(await page.run('location.hostname')).toBe('127.0.0.1')
  })

  it('puts the three columns under one another in a narrow window', async () => {
    await page.size(400, 800)
    await page.until(`(() => { const [a, b, c] = [...document.querySelectorAll('.event.loud > .row')][0].querySelectorAll('.cell'); return b.getBoundingClientRect().top > a.getBoundingClientRect().top && c.getBoundingClientRect().top > b.getBoundingClientRect().top })()`)
    await page.until('document.documentElement.scrollWidth <= innerWidth')
    await page.size(1440, 900)
    expect(page.errors).toEqual([])
  })

  it('goes on by itself where it was once the command runs again, tells another program nothing, and is the new page after an update', async () => {
    const { port, secret } = server, id = made.steps.find((step) => step.in === 'Are you online?')!.id
    await page.click(`${is(id)} .time`)
    await page.until(`document.querySelector('${is(id)} .whole h3')`)
    await server.close()
    await page.until("document.querySelector('#now h1').textContent === 'The dashboard has ended'")
    const told: string[] = []
    const other = createServer((request, response) => { told.push(request.url ?? ''); response.writeHead(200).end('yes') })
    await new Promise<void>((done) => other.listen(port, '127.0.0.1', done))
    await expect.poll(() => told.length, { timeout: 8_000 }).toBeGreaterThan(0)
    await page.click('#which button', 'What reached you')
    await page.click('#which button', 'Everything')
    expect(told.join()).not.toContain(secret)
    other.closeAllConnections()
    await new Promise((done) => other.close(done))
    append(message('meanwhile', 'agent-7', 'The icon is right now.'))
    server = await serve(watcher, { port, secret })
    await page.until(`document.querySelector('#now h1').textContent !== 'The dashboard has ended' && document.querySelector('${is('meanwhile')}')`)

    // A newer Harness: the page is loaded again, with what was open in it.
    await page.click(`${is(id)} .time`)
    await page.until(`document.querySelector('${is(id)} .whole h3')`)
    await page.run('void (window.isOld = true)')
    await server.close()
    server = await serve(watcher, { port, secret }, 'another build')
    await page.until(`window.isOld === undefined && document.querySelector('${is(id)} .whole h3')`)
  })

  /** A loud event of its own, to press Wrong on. */
  const loud = async (id: string): Promise<void> => {
    append(news(id, 'agent-4', 'Shall I print it?'), { id: `${id}-l`, at: at(), kind: 'look', title: 'Looked', agent: 'agent-4', from: [id], ms: 900, runs: [] }, { id: `${id}-d`, at: at(), kind: 'decision', title: 'Opened d95 for docs links: Print it?', agent: 'agent-4', from: [`${id}-l`] })
    await reads(id, /Print it\?/, 2)
  }
  const note = (id: string): Promise<string> => page.run(`document.querySelector('${is(id)} .judged input').value`)

  it('says that a mark was not kept, holds it, and keeps it once the command answers again', async () => {
    await loud('fails')
    await page.run("(() => { window.realFetch = fetch; window.fetch = (to, how) => (/\"mark\"/.test(how?.body ?? '') ? Promise.reject(new Error('It does not answer.')) : realFetch(to, how)) })()")
    await page.click(`${is('fails')} .button.wrong`)
    await page.type('it was printed')
    // Leaving the field by opening the row draws it anew at once.
    await page.click(`${is('fails')} .time`)
    await page.until(`/^Not kept/.test(document.querySelector('${is('fails')} .judged [role=status]').textContent)`)
    expect(await note('fails')).toBe('it was printed')
    await page.click(`${is('fails')} .judged .button`, 'Too late')
    await page.run('void load()')
    await page.until(`document.querySelector('${is('fails')} .button.wrong[aria-pressed=true]') && /^Not kept/.test(document.querySelector('${is('fails')} .judged [role=status]').textContent)`)
    expect(marked()).not.toContain('it was printed')
    // Nor does a newer Harness, which loads the whole page anew, before it is kept.
    await page.run("(() => { late = 'page'; goLate() })()")
    expect(await page.run('typeof realFetch')).toBe('function')
    await page.run('(() => { window.fetch = realFetch; void load() })()')
    await page.until("typeof realFetch === 'undefined' && document.querySelectorAll('.event').length > 20")
    await page.until(`document.querySelector('${is('fails')} .judged [role=status]')?.textContent === 'Kept'`)
    expect(marked().trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)).at(-1)).toMatchObject({ step: 'fails-d', right: false, note: 'it was printed', cause: { what: 'late' } })
    expect(await note('fails')).toBe('it was printed')
    await page.key('Escape')
  })

  it('keeps a note that is being written where Escape closes the event, and where all is loaded anew', async () => {
    await loud('esc')
    await page.click(`${is('esc')} .time`)
    await page.until("document.querySelector('.whole')")
    await page.click(`${is('esc')} .button.wrong`)
    await page.type('it was closed')
    await page.key('Escape')
    await page.until("!document.querySelector('.whole')")
    await expect.poll(() => marked(), { timeout: 8_000 }).toContain('it was closed')
    expect(await note('esc')).toBe('it was closed')
    await loud('anew')
    await page.click(`${is('anew')} .button.wrong`)
    await page.type('the first half ')
    // As after the connection was away.
    await page.run("document.querySelector('.event.quiet').dataset.old = 'yes'; load()")
    await page.type('and the second')
    expect(await note('anew')).toBe('the first half and the second')
    await page.key('Enter')
    await page.until("!document.querySelector('.event[data-old]')")
    await page.until(`document.querySelector('${is('anew')} .judged input').value === 'the first half and the second'`)
    // A field they only stand in keeps nothing back.
    await page.click(`${is('anew')} .judged input`)
    await page.run("document.querySelector('.event.quiet').dataset.old = 'yes'; load()")
    await page.until("!document.querySelector('.event[data-old]')")
  })

  it('shows no cause that was taken back with the mark it was of', async () => {
    await loud('cause')
    const pressed = `[...document.querySelectorAll('${is('cause')} .judged [aria-pressed=true]')].map((one) => one.textContent).join()`, row = is('cause'), kept = (what: string): Promise<void> => page.until(`${pressed} === '${what}' && document.querySelector('${row} [role=status]').textContent === 'Kept'`)
    await page.click(`${is('cause')} .button.wrong`)
    await page.click(`${is('cause')} .judged .button`, 'Too late')
    await kept('Wrong,Too late')
    await page.click(`${is('cause')} .button.right`)
    await kept('Right')
    await page.click(`${is('cause')} .button.wrong`)
    await kept('Wrong')
    await page.key('Enter')
  })

  it('leaves what is under the mouse where it is between press and release, and the keys on the button they were on', async () => {
    append({ id: 'tp', at: at(), kind: 'conversation', title: '', began: 'person' }, { id: 'tp1', at: at(), kind: 'heard', title: '', in: 'print the card', ms: 1, talk: 'tp' }, { id: 'tp1-s', at: at(), kind: 'said', title: 'Said: Okay.', in: 'Okay.', from: ['tp1'], talk: 'tp', ms: 1 })
    await reads('tp1', /Okay\./, 2)
    await top()
    const where = `(() => { const { left, top } = document.querySelector('${is('tp1')} .button.right').getBoundingClientRect(); return [Math.round(left), Math.round(top)] })()`, was = await page.run(where)
    await page.run(`(() => { const one = document.querySelector('${is('tp1')}'); window.moves = 0; new MutationObserver((all) => { moves += all.filter((it) => [...it.removedNodes].includes(one)).length }).observe(one.parentElement, { childList: true }); one.querySelector('.button.right').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 })) })()`)
    append(news('tp-other', 'agent-7', 'The icon is right.'), { id: 'tp2', at: at(-500), kind: 'heard', title: '', in: 'and the menu', ms: 1, talk: 'tp' }, { id: 'tp2-t', at: at(-500), kind: 'talk', title: 'Answering', from: ['tp2'], in: 'x', talk: 'tp' })
    await reads('tp2', /Thinking/, 1)
    expect([await page.run('moves'), await page.run(where)]).toEqual([0, was])
    await page.run(`void document.querySelector('${is('tp1')} .button.right').dispatchEvent(new PointerEvent('pointerup', { bubbles: true }))`)
    append({ id: 'tp2-t', title: 'Answered', ms: 9, runs: [{ out: '<say>Yes.</say>', ms: 9 }] }, { id: 'tp', ended: 'goodbye', ms: 9 })
    await page.until(`!document.querySelector('${is('tp2')}.live')`)
    // By the keys: the news of their own mark draws the row anew.
    await loud('keys')
    await page.run(`(() => { document.querySelector('${is('keys')} .button.wrong').click(); document.querySelector('${is('keys')} .button.wrong').focus(); window.its = document.querySelector('${is('keys')}') })()`)
    await page.until(`document.querySelector('${is('keys')}') !== its`)
    expect(await page.run(`document.activeElement === document.querySelector('${is('keys')} .button.wrong')`)).toBe(true)
  })

  it('takes nothing from the person who writes a note on a row while that very event is thought about anew', async () => {
    append(message('noted', 'agent-4', 'Shall I print the menu?'), { id: 'noted-1', at: at(), kind: 'look', title: 'Looked at it', agent: 'agent-4', from: ['noted'], ms: 900, runs: [] },
      { id: 'noted-2', at: at(), kind: 'decision', title: 'Opened d98 for docs links: Print the menu?', agent: 'agent-4', from: ['noted-1'] })
    await reads('noted', /Print the menu\?/, 2)
    await page.key('Escape')
    await page.click(`${is('noted')} .button.wrong`)
    // A press on it opens nothing.
    await page.until("document.activeElement?.placeholder === 'Why?' && !document.querySelector('.whole')")
    await page.type('the menu was ')
    append({ id: 'noted-3', at: at(), kind: 'check', title: 'Checking it', agent: 'agent-4', from: ['noted-1'], in: 'x' })
    // Another event that came after it stands there: so this one has had its news as well.
    append(news('noted2', 'agent-5', 'The lamps are on.'))
    await page.until(`document.querySelector('${is('noted2')}')`)
    await page.type('printed ')
    append({ id: 'noted-3', title: 'Checked', ms: 5, runs: [{ ms: 5, out: '{"same":"","why":"Nothing covers it."}' }] }, { id: 'noted-4', at: at(), kind: 'decision', title: 'Closed: Print the menu?', agent: 'agent-4', from: ['noted-1'] }, news('noted3', 'agent-6', 'The doors are shut.'))
    await page.until(`document.querySelector('${is('noted3')}')`)
    await page.type('already')
    await page.key('Enter')
    await expect.poll(() => marked(), { timeout: 8_000 }).toContain('the menu was printed already')
    // And once they have left it, the news is drawn, with their mark.
    await reads('noted', /It no longer waits for you: Print the menu\?/, 2)
    await page.until(`document.querySelector('${is('noted')} .button.wrong[aria-pressed=true]') && document.querySelector('${is('noted')} .judge input').value === 'the menu was printed already'`)
  })

  it('takes nothing from the person who writes a note on a turn of a talk while the talk goes on', async () => {
    append({ id: 'tn', at: at(), kind: 'conversation', title: '', began: 'person' }, { id: 'tn1', at: at(), kind: 'heard', title: '', in: 'print the menu', ms: 1, talk: 'tn' }, { id: 'tn1-s', at: at(), kind: 'said', title: 'Said: Okay.', in: 'Okay.', from: ['tn1'], talk: 'tn', ms: 1 })
    await reads('tn1', /Okay\./, 2)
    await page.click(`${is('tn1')} .button.wrong`)
    await page.until("document.activeElement?.placeholder === 'Why?'")
    await page.type('I said the ')
    append(news('tn-other', 'agent-7', 'The icon is right.'), { id: 'tn2', at: at(-500), kind: 'heard', title: '', in: 'and the card', ms: 1, talk: 'tn' }, { id: 'tn2-t', at: at(-500), kind: 'talk', title: 'Answering', from: ['tn2'], in: 'x', talk: 'tn' })
    await reads('tn2', /Thinking/, 1)
    // The new turn stands over the one before it.
    expect(await page.run(`document.querySelector('${is('tn2')}').nextElementSibling.dataset.id`)).toBe('tn1')
    await page.type('card')
    await page.key('Enter')
    await expect.poll(() => marked(), { timeout: 8_000 }).toContain('I said the card')
    // It is the talk's place again once they have left it.
    await page.until("[...document.querySelectorAll('.event')].slice(0, 2).map((one) => one.dataset.id).join() === 'tn2,tn1'")
    append({ id: 'tn2-t', title: 'Answered', ms: 9, runs: [{ out: '<say>Yes.</say>', ms: 9 }] }, { id: 'tn', ended: 'goodbye', ms: 9 })
    await page.until(`!document.querySelector('${is('tn2')}.live')`)
    expect(page.errors).toEqual([])
  })
})
