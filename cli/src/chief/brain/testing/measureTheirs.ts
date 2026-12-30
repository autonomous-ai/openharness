/**
 * Three of Chief's one-word checks, two ways, on made-up sets: A, our model's odds; B, the word as text from a model of theirs (reason.ts
 * `isTheirs`), here deepseek-flash through the relay's /deepseek/anthropic. 4: whether a project's notes bear out a sentence (passing.ts).
 * 6: whether the notes bear out what Chief is about to answer (borne.ts). 7: Chief's pick with the person's past calls beside it (recall.ts).
 * Each item once each way, six calls at once at most. Measured alone, nothing changed by it.
 *
 *   npx tsx src/chief/brain/testing/measureTheirs.ts <file for the results>
 *
 * 2026-12-30, deepseek-flash, with thinking off as reason.ts asks: 4, 48 of 48 both ways; 6, 90 of 92 against ours' 80 (and of the right
 * kinds 20 of 22 against 22); 7, 35 of 43 against ours' 30. Without thinking off it spent all 8 tokens thinking, and gave no word at all.
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import { appendFileSync, readFileSync } from 'node:fs'
import type { Decision } from '../../types.js'
import type { LookAccess } from '../reason.js'

const set = JSON.parse(readFileSync(new URL('./recall.json', import.meta.url), 'utf8')) as { zone: string; decisions: Decision[] }
// recall.ts reads the zone once, as it loads: the past calls are told as recall.json was measured.
process.env.TZ = set.zone
const { command, rehearsalModel } = await import('./rehearse.js')
const { each } = await import('./score.js')
const { bears } = await import('../borne.js')
const { asking } = await import('../look.js')
const { known, nearest, pickBeside } = await import('../recall.js')
const { sectionsOf, stamp, writeSection } = await import('../page.js')
const { QUESTIONS, KINDS } = await import('./measureCases.js')
const { AGENTS, DECISIONS, PAGE } = await import('./talkCases.js')
const { PASSING } = await import('./casesPassing.js')

const MINUTE = 60_000
const AT_ONCE = 6
/** The run stops taking new items after this. */
const RUN_MS = 28 * MINUTE

/** One request to the model, as the tap saw it. */
interface Call { path: string; status?: number; ms: number; said?: string; top?: string[]; failed?: string }
const tapped = new AsyncLocalStorage<Call[]>()
let refused = false
const real = globalThis.fetch
globalThis.fetch = async (url, init) => {
  const into = tapped.getStore(), path = new URL(String(url)).pathname
  if (!into || !/\/v1\/(?:messages|chat\/completions)$/.test(path)) return real(url, init)
  const from = Date.now()
  try {
    const response = await real(url, init)
    const body = await response.clone().text().catch(() => '')
    const call: Call = { path: path.endsWith('/messages') ? 'messages' : 'completions', status: response.status, ms: Date.now() - from }
    if (response.status === 429) refused = true
    try {
      const json = JSON.parse(body) as { content?: Array<{ type: string; text?: string }>; choices?: Array<{ logprobs?: { content?: Array<{ top_logprobs?: Array<{ token: string }> }> } }> }
      if (json.content) call.said = json.content.map((c) => (c.type === 'text' ? c.text ?? '' : `<${c.type}>`)).join('')
      if (json.choices) call.top = (json.choices[0]?.logprobs?.content?.[0]?.top_logprobs ?? []).slice(0, 4).map(({ token }) => token)
    } catch { /* not JSON: the status says it */ }
    into.push(call)
    return response
  } catch (error) {
    into.push({ path, ms: Date.now() - from, failed: error instanceof Error ? error.name : 'unknown' })
    throw error
  }
}

type Way = 'A' | 'B'
interface Item { check: 4 | 6 | 7; id: string; expect: string; ask(access: LookAccess): Promise<string | undefined> }
interface Result { check: number; id: string; way: Way; expect: string; got?: string; answered: boolean; why?: string; calls: Call[] }

/** Whether each call gave its word: anything else is no answer, whatever the check made of it. */
function whyNone(calls: Call[], words: readonly string[]): string | undefined {
  if (!calls.length) return 'no call'
  for (const call of calls) {
    if (call.failed) return call.failed
    if (call.status !== 200) return `status ${call.status}`
    if (call.said !== undefined) {
      const word = /^[\p{L}\p{N}]+(?=[.!]?$)/u.exec(call.said.trim().toLowerCase())?.[0]
      if (!words.includes(word ?? '')) return `said ${JSON.stringify(call.said.slice(0, 80))}`
    } else if (!call.top?.some((token) => { const piece = token.trim().toLowerCase(); return words.some((word) => piece === word || (piece.length > 1 && word.startsWith(piece))) })) return `top ${JSON.stringify(call.top ?? [])}`
  }
  return undefined
}

/** 6: the world of talkCases.ts as Talk's check has it (brief.ts `sources`, beside.ts): the page, what the agents wrote, and the decision before them. */
function talkNotes(now: number, asked?: (typeof DECISIONS)[number]): string[] {
  let page = ''
  for (const [project, lines] of PAGE) {
    const done = writeSection(page, project, lines.map(([text, ago]) => `${text} (${stamp(now - ago * MINUTE)})`), now)
    if (!done.ok) throw new Error(done.why)
    page = done.page
  }
  const written = AGENTS.flatMap(({ name, said }) => said.filter(([, from]) => from !== 'tool').map(([ago, from, text]) => `${stamp(now - ago * MINUTE)} · ${from === 'agent' ? `${name} wrote to them` : `they wrote to ${name}`}: "${text}"`))
  return [page, written.join('\n'), ...(asked ? [[asked.spoken, asked.about, asked.facts.join('; ')].filter(Boolean).join('\n')] : [])]
}

/** 4: for each made-up project, one sentence its points bear out and one they do not (made up here). */
const SAID: Record<string, [yes: string, no: string]> = {
  'Shop': ['The new menu page is live.', 'The cake photos are up on the menu page.'],
  'Billing': ['Card payments fail on phones since noon.', 'Card payments fail on phones because of the new update.'],
  'Bakery plan': ['The plan is due at the bank by Thursday.', 'The plan went to the bank on Thursday.'],
  'Garden': ['The plant list is in order again.', 'The new plants went in the ground today.'],
  'Reading club': ['41 of the 50 letters are translated.', 'All 50 letters are translated.'],
  'Choir site': ['The site shows the next three concerts.', 'Tickets can now be bought on the site.'],
  'Wall clock': ['The chime stops after two minutes on battery.', 'The maker of the part sent a fix for the chime.'],
  'Timetable': ['Two agents work on the same page, and one of them waits.', 'The timetable is finished.'],
  'Tasting menu': ['Seven courses are written, each with a wine.', 'The price of the evening is set.'],
  'Kettle manual': ['The drawings come next.', 'The 300 copies are printed.'],
  'Mural': ['The fish glow in the dark now.', 'The whole mural is painted twice.'],
  'Phone app': ['It starts in half the time it took.', 'Build 1.4.2 crashed on old phones.'],
  'Desk plants': ['The watering plan is fixed for two of the plants.', 'Two of the plants died from the wrong watering.'],
  'Porch': ['The second carpenter is 800 dollars cheaper.', 'The second carpenter is 800 dollars dearer.'],
  'Newsletter': ['It went to 1,240 people this morning.', 'It went to 1,240 people, and none came back.'],
  'Cups': ['The first eight cups arrive on 4 January.', 'The first eight cups arrived today.'],
  'Business model': ['The low mountain one is written to the end.', 'Both models are written to the end.'],
  'Ticket office': ['Tickets can be bought, though some people wait a minute.', 'Tickets cannot be bought right now.'],
  'Night bus': ['The map is drawn, but the city has not sent the stops.', 'The city sent the stops this morning.'],
  'Museum guide': ['The guide is recorded in English and French.', 'The guide is recorded in English, French and Vietnamese.'],
  'Tiệm bánh': ['Trang đặt bánh đã lên từ sáng nay.', 'Ảnh bánh mới đã lên trang.'],
  'Lịch học': ['Lịch tuần sau đã xong.', 'Danh sách lớp đã mở được trên điện thoại.'],
  'Search': ['Results now come in a third of a second.', 'Results now take two seconds.'],
  'Old photos': ['600 of the 2,000 photos are sorted by year.', 'All 2,000 photos are sorted by year.'],
}

function items(now: number): Item[] {
  const signal = (): AbortSignal => new AbortController().signal
  const borne = (asked: string, told: string[], one: string) => async (access: LookAccess) => ((await bears({ asked, told, sentences: [one] }, access, signal())).length ? 'yes' : 'no')
  const six: Item[] = QUESTIONS.flatMap(({ say, before, right, wrong }, n) => {
    const told = talkNotes(now, before?.tap === undefined ? undefined : DECISIONS[before.tap])
    return [{ check: 6 as const, id: `q${n} right`, expect: 'yes', ask: borne(say, told, right) }, { check: 6 as const, id: `q${n} wrong`, expect: 'no', ask: borne(say, told, wrong) }]
  })
  // The right ones of the kinds an answer can be: asked with nothing before them.
  const kinds: Item[] = KINDS.map(({ kind, say, right }, n) => ({ check: 6, id: `kind${n} ${kind}`, expect: 'yes', ask: borne(say, talkNotes(now), right) }))
  const four: Item[] = PASSING.flatMap(({ project, points }) => {
    const done = writeSection('', project, points.map(([text, ago]) => `${text} (${stamp(now - ago * MINUTE)})`), now)
    if (!done.ok) throw new Error(done.why)
    const { lines } = sectionsOf(done.page, now)[0]!, [yes, no] = SAID[project]!
    // As passing.ts asks it.
    const told = [`It is ${new Date(now).toLocaleDateString('en-GB', { weekday: 'long' })}, ${stamp(now)}.`, `The project: ${project}`, `The notes:\n${lines.join('\n')}`].join('\n')
    const odds = (one: string) => async (access: LookAccess) => ((await asking(access).borne(`${told}\n\nThe sentence: "${one}"`, signal())) >= 2 ? 'yes' : 'no')
    return [{ check: 4 as const, id: `${project} yes`, expect: 'yes', ask: odds(yes) }, { check: 4 as const, id: `${project} no`, expect: 'no', ask: odds(no) }]
  })
  // Each decision they answered, as it was before their answer, with the calls they had made by then beside it.
  const seven: Item[] = set.decisions.filter((d) => d.how !== 'later' && d.how !== 'moved_on' && Number.isInteger(d.call) && d.options[d.call!] !== undefined).flatMap((d) => {
    const { call, words: _w, how: _h, called: _c, sent: _s, outcome: _o, ...open } = d
    if (!nearest(open, known(open, set.decisions)).length) return []
    return [{ check: 7 as const, id: d.id, expect: String(call), ask: async (access: LookAccess) => { const found = await pickBeside(open as Decision, set.decisions, access, { signal: signal() }); return found && String(found.pick) } }]
  })
  return [...six, ...kinds, ...four, ...seven]
}

const median = (all: number[]): number | undefined => { const sorted = [...all].sort((a, b) => a - b); return sorted.length ? sorted[sorted.length >> 1] : undefined }

async function main(): Promise<void> {
  const [file] = process.argv.slice(2).filter((arg) => !arg.startsWith('--'))
  if (!file) throw new Error('name a file for the results')
  const model = await rehearsalModel()
  if (!model.minds?.talk) throw new Error('the relay gives no talk mind')
  const ways: Record<Way, LookAccess> = { A: model, B: { baseUrl: model.minds.talk.baseUrl, model: 'deepseek-flash', key: model.key, isTheirs: true } }
  console.log(`A: ${model.model} at ${new URL(model.baseUrl).pathname}; B: deepseek-flash at ${new URL(ways.B.baseUrl).pathname}; zone ${Intl.DateTimeFormat().resolvedOptions().timeZone}`)
  const began = Date.now(), now = began, all = items(now), results: Result[] = []
  let skipped = 0
  const run = async (item: Item): Promise<void> => {
    for (const way of ['A', 'B'] as const) {
      if (refused || Date.now() - began > RUN_MS) { skipped++; continue }
      const calls: Call[] = []
      let got: string | undefined, thrown: string | undefined
      try { got = await tapped.run(calls, () => item.ask(ways[way])) } catch (error) { thrown = error instanceof Error ? `${error.name}: ${error.message}` : 'unknown' }
      const words = item.check === 7 ? set.decisions.find((d) => d.id === item.id)!.options.map((_, i) => String.fromCharCode(97 + i)) : ['yes', 'no']
      const why = thrown ?? whyNone(calls, words) ?? (got === undefined ? 'no pick' : undefined)
      const result: Result = { check: item.check, id: item.id, way, expect: item.expect, ...(got !== undefined && { got }), answered: !why, ...(why && { why }), calls }
      results.push(result)
      appendFileSync(file, `${JSON.stringify(result)}\n`)
    }
  }
  // 4 and 6 make one call an item; 7 one for each order of its options, three at most: two items at once.
  await each(all.filter((item) => item.check !== 7), AT_ONCE, run)
  await each(all.filter((item) => item.check === 7), 2, run)
  const lines: string[] = []
  for (const [name, of] of [['4 passing', (r: Result) => r.check === 4], ['6 borne, QUESTIONS', (r: Result) => r.check === 6 && r.id.startsWith('q')], ['6 borne, KINDS (all right)', (r: Result) => r.check === 6 && r.id.startsWith('kind')], ['7 pick', (r: Result) => r.check === 7]] as const) {
    for (const way of ['A', 'B'] as const) {
      const its = results.filter((r) => r.way === way && of(r)), answered = its.filter((r) => r.answered), right = answered.filter((r) => r.got === r.expect).length
      const safe = its.filter((r) => !r.answered && r.check !== 7 && r.expect === 'no').length
      const ms = median(its.flatMap((r) => r.calls.filter((c) => c.status === 200).map((c) => c.ms)))
      lines.push(`${name.padEnd(28)} ${way}  items ${its.length}  right ${right}  wrong ${answered.length - right}  no answer ${its.length - answered.length}${name.startsWith('7') ? '' : ` (of those on the safe side rightly: ${safe})`}  ms/call median ${ms ?? '-'}`)
    }
  }
  const odd = results.filter((r) => !r.answered).map((r) => `  ${r.way} ${r.check} ${r.id}: ${r.why}`)
  const summary = [...lines, `skipped ${skipped}${refused ? ' (429)' : ''}, ${Math.round((Date.now() - began) / 1000)} s`, 'No answer:', ...odd].join('\n')
  appendFileSync(file, `${JSON.stringify({ summary })}\n`)
  console.log(summary)
}
await command(main)
