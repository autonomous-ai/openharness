// The page of `harness chief watch`: what Chief's brain does, step by step. It asks this command's own server and nothing
// else, and builds every line with textContent: what an agent wrote is shown, never run.
'use strict'

const $ = (id) => document.getElementById(id)
/** h('p.soft', {title}, 'words', node): an element with its classes, properties and children. */
function h(what, ...rest) {
  const [tag, ...classes] = what.split('.')
  const element = document.createElement(tag || 'div')
  if (classes.length) element.className = classes.join(' ')
  for (const one of rest.flat(Infinity)) {
    if (one === null || one === undefined || one === false) continue
    if (typeof one === 'object' && !(one instanceof Node)) {
      for (const [key, value] of Object.entries(one)) {
        if (value === undefined || value === null) continue
        if (key.startsWith('on')) element.addEventListener(key.slice(2), value)
        else if (key.startsWith('aria-') || key.startsWith('data-') || key === 'role') element.setAttribute(key, value)
        else if (key === 'style') for (const [name, set] of Object.entries(value)) element.style.setProperty(name, set)
        else element[key] = value
      }
    } else element.append(one)
  }
  return element
}

const secret = location.pathname.split('/')[1]
/** Whether the page's own command answers at this address again. Another program may have taken its port while it was away:
 *  that one is told nothing. */
async function isOurs() {
  const nonce = [...crypto.getRandomValues(new Uint8Array(16))].map((one) => one.toString(16).padStart(2, '0')).join(''), bytes = (text) => new TextEncoder().encode(text)
  try {
    const answer = await (await fetch(`/here?${nonce}`, { redirect: 'error' })).text()
    const key = await crypto.subtle.importKey('raw', bytes(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
    const proof = [...new Uint8Array(await crypto.subtle.sign('HMAC', key, bytes(`here ${nonce}`)))].map((one) => one.toString(16).padStart(2, '0')).join('')
    return answer === proof
  } catch { return false }
}

async function ask(question) {
  if (link === 'over') throw new Error('The monitor has ended.')
  const response = await fetch('ask', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(question) })
  if (!response.ok) throw new Error(`The monitor answered ${response.status}.`)
  return response.json()
}

// --- Words ---

const KINDS = {
  message: 'Agent', look: 'Look', check: 'Check', think: 'Think', decision: 'Decision', touch: 'Touch', heard: 'You said', talk: 'Answer', said: 'Chief said', sent: 'Sent', page: 'Page', rule: 'Rule', fault: 'Fault', conversation: 'Talk', held: 'No talk',
}
const FILTERS = [
  ['Decisions', ['decision']], ['Looks', ['look', 'check']], ['Agents', ['message']], ['Talk', ['conversation', 'touch', 'heard', 'talk', 'said', 'held']], ['Sent', ['sent']], ['Think', ['think', 'page', 'rule']], ['Faults', ['fault']],
]
const WENT_IN = { message: 'What the agent wrote', heard: 'What was heard', said: 'What was said', sent: 'What was sent', page: 'What it wrote down' }
const EARLY = { begun: 'on a pause', stood: 'began early', dropped: 'dropped, they went on' }
const CAUSES = { misheard: 'Misheard', 'not-told': 'Not told', thought: 'Thought wrong', code: 'Held by code', late: 'Late' }
const ENDED = { goodbye: 'they said goodbye', silence: 'nobody spoke for 20 s', touch: 'they touched to end it', later: 'they said later', lost: 'the Pro went' }
const long = (ms) => (ms < 60_000 ? `${Math.round(ms / 1000)} s` : `${Math.floor(ms / 60_000)}:${two(Math.round(ms % 60_000 / 1000))} min`)
const PERSON = new Set(['touch', 'heard', 'said', 'sent'])
const MARKABLE = new Set(['look', 'check', 'think', 'decision', 'talk', 'said', 'sent'])
const PROMPTS = { 'think-look': 'the look', 'think-check': 'the check', 'think-still': 'the check of what still waits', think: 'Think', talk: 'Talk', second: 'the second thought' }

const two = (n) => String(n).padStart(2, '0')
const clock = (iso) => { const at = new Date(iso); return `${two(at.getHours())}:${two(at.getMinutes())}:${two(at.getSeconds())}` }
const dayOf = (iso) => new Date(iso).toDateString()
function dayName(iso) {
  const at = new Date(iso), yesterday = new Date()
  yesterday.setDate(yesterday.getDate() - 1)
  if (at.toDateString() === new Date().toDateString()) return 'Today'
  if (at.toDateString() === yesterday.toDateString()) return 'Yesterday'
  return at.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })
}
const when = (iso) => (dayOf(iso) === new Date().toDateString() ? clock(iso) : `${dayName(iso)}, ${clock(iso)}`)
const took = (ms) => (ms < 10_000 ? `${(ms / 1000).toFixed(1)} s` : ms < 90_000 ? `${Math.round(ms / 1000)} s` : `${Math.round(ms / 60_000)} min`)
const number = (n) => n.toLocaleString()
const count = (n, one, many = `${one}s`) => `${number(n)} ${n === 1 ? one : many}`
function since(iso) {
  const minutes = Math.round((Date.now() - Date.parse(iso)) / 60_000)
  return minutes < 1 ? 'now' : minutes < 60 ? `${minutes} min` : minutes < 48 * 60 ? `${Math.round(minutes / 60)} h` : `${Math.round(minutes / 1440)} days`
}

const minute = (iso) => (dayOf(iso) === new Date().toDateString() ? clock(iso).slice(0, 5) : `${new Date(iso).toLocaleDateString(undefined, { weekday: 'long' })} ${clock(iso).slice(0, 5)}`)
const isPutOff = (one) => !!one.until && Date.parse(one.until) > Date.now()

// --- What is known ---

let now = null
let link = 'opening' // opening, live, over
/** Steps by id, and in order, newest first, as the filter has them. */
let steps = []
let known = new Map()
let more = false
let asking = 0
let failed = ''
let waiting = 0
const unfolded = new Set()
const filter = { agent: '', kinds: [], decision: '', words: '' }

const agentOf = (id) => now?.agents.find((agent) => agent.id === id)
const nameOf = (id) => agentOf(id)?.name ?? 'an agent that is gone'
const filtered = () => !!(filter.agent || filter.kinds.length || filter.decision || filter.words)
const bringing = (step) => step.runs?.filter((run) => run.bring).length ?? 0
const underWay = (step) => (((step.kind === 'look' || step.kind === 'think' || step.kind === 'check' || step.kind === 'talk') && !step.runs && !step.code) || (step.kind === 'heard' && step.words === undefined)) && step.ms === undefined
  && (now?.chief === 'ready' || now?.chief === 'starting') && Date.now() - Date.parse(step.at) < 5 * 60_000
/** What leaves the person alone: there is a lot of it, and it is told in one line. */
const leaves = (step) => (step.early === 'dropped' || step.kind === 'message' || (step.kind === 'heard' && step.words === undefined) || step.kind === 'page' || (step.kind === 'look' && bringing(step) < 2) || (step.kind === 'think' && !step.decision)) && !step.mark && !underWay(step)

const passes = (step) => (!filter.agent || step.agent === filter.agent) && (!filter.kinds.length || filter.kinds.includes(step.kind)) && (!filter.decision || step.decision === filter.decision)

function put(step) {
  const had = known.get(step.id)
  if (had) { Object.assign(had, step); if (!step.mark) delete had.mark; return false }
  known.set(step.id, step)
  let at = 0
  while (at < steps.length && steps[at].at > step.at) at += 1
  steps.splice(at, 0, step)
  return true
}

async function load(older = false) {
  const turn = ++asking
  if (!older) { steps = []; known = new Map(); more = false; waiting = 0; failed = '' }
  drawRows('loading')
  try {
    const answer = await ask({ get: 'steps', filter, ...(older && steps.length ? { before: steps.at(-1).id } : {}) })
    if (turn !== asking) return
    for (const step of answer.steps) if (!known.has(step.id)) { known.set(step.id, step); steps.push(step) }
    steps.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0))
    // Older days still being read come by themselves; asking again at once would only spin.
    more = answer.more && answer.steps.length > 0
  } catch (error) { if (turn !== asking) return; failed = error.message }
  drawRows()
}

// --- Live ---

let wordsLater
let build = ''
async function listen() {
  if (!await isOurs()) { if (link !== 'over') { link = 'over'; drawNow() } setTimeout(listen, 1_500); return }
  link = 'opening'
  const events = new EventSource('events')
  events.onopen = () => { link = 'live'; drawNow(); void load() }
  events.onmessage = ({ data }) => {
    const news = JSON.parse(data)
    // The command runs again from a newer Harness: so does this page, where the person is.
    if (news.build) { if (build && news.build !== build) location.reload(); build = news.build; return }
    if (news.now) { const was = now; now = news.now; toldNow(was) }
    if (news.again) { void load(); void drawDetail(true) } else if (news.steps) toldSteps(news.steps)
  }
  // It ended, or this computer slept: at the same address when it runs again.
  events.onerror = () => {
    if (link !== 'over') { link = 'over'; drawNow() }
    events.close()
    setTimeout(listen, 1_500)
  }
}

function toldSteps(told) {
  let added = 0
  if (filter.words) {
    // Only the server reads whole steps.
    clearTimeout(wordsLater)
    wordsLater = setTimeout(async () => {
      const { steps: found } = await ask({ get: 'steps', filter, limit: 100 })
      if (found.reduce((sum, step) => sum + put(step), 0)) drawRows()
    }, 800)
    for (const step of told) if (known.has(step.id)) put(step)
  } else for (const step of told) if (known.has(step.id) || passes(step)) added += put(step)
  if ($('rows').scrollTop > 60 && added) { waiting += added; $('fresh').hidden = false; $('fresh').textContent = `${number(waiting)} new` } else drawRows()
  if (told.some((step) => step.id === shown.step || shown.ids?.has(step.id))) void drawDetail(true)
}

function toldNow(was) {
  drawNow()
  const names = (all) => all?.agents.map((agent) => `${agent.id} ${agent.name}`).sort().join()
  if (names(was) !== names(now)) { drawAgents(); drawRows() }
  if (was?.loading && !now.loading && !more) { more = true; drawRows() }
  if (shown.view === 'all' && JSON.stringify([was?.agents, was?.waiting, was?.page]) !== JSON.stringify([now.agents, now.waiting, now.page])) void drawDetail(true)
}

// --- Now ---

function drawNow() {
  drawMind()
  const top = $('now')
  if (!now) { top.replaceChildren(h('.state', h('.light.off'), h('div', h('h1', link === 'over' ? 'The monitor has ended' : 'Opening Chief')))); return }
  const waits = now.waiting.filter((one) => !isPutOff(one)), put = now.waiting.length - waits.length
  const say = link === 'over' ? ['fault', 'The monitor has ended', 'Run harness chief watch again and this page goes on by itself.']
    : now.chief === 'away' ? ['fault', `${now.on} does not answer`, 'Chief runs there. It is asked again until it does.']
    : now.chief === 'off' ? ['off', `Chief is not running${now.on ? ` on ${now.on}` : ' here'}`, `It starts with a Harness Pro on the cable.${now.steps ? ' What it did before is below.' : ''}`]
      : now.chief === 'no-model' ? ['fault', 'Chief has no model', 'It waits for its key or the Harness server, and looks again every minute.']
        : now.chief === 'starting' ? ['off', 'Chief is reading your agents', `It started ${since(now.since)} ago.`.replace('now ago', 'just now')]
          : waits.length ? ['waits', `${count(waits.length, 'decision waits', 'decisions wait')} for you`, waits[0].question]
            : ['well', 'Nothing waits for you', `Chief has run ${now.on ? `on ${now.on} ` : ''}since ${when(now.since)}`]
  const here = now.computers.filter((one) => one.reachable).length, away = now.computers.length - here
  const figure = (value, name, title, bad) => h(bad ? 'div.bad' : 'div', { title }, h('dt', name), h('dd', value))
  document.title = waits.length && now.chief === 'ready' ? `(${waits.length}) Chief` : 'Chief'
  top.replaceChildren(
    h('.state', h(`.light.${say[0]}`), h('div', h('h1', say[1]), h('p', say[2], put > 0 && ` · ${number(put)} put off`))),
    h('dl.figures',
      figure(number(now.agents.length), `${now.agents.length === 1 ? 'agent' : 'agents'}, ${count(here, 'computer')}`, away ? `Not reachable: ${now.computers.filter((one) => !one.reachable).map((one) => one.name).join(', ')}` : now.computers.map((one) => one.name).join(', ')),
      figure(number(now.looking), 'being looked at'),
      now.model && figure(now.model.calls ? took(now.model.middle) : 'none', 'model answers in', `The last hour: ${count(now.model.calls, 'call')}, the slowest ${took(now.model.slowest)}, ${now.model.failed} failed`, now.model.failed > now.model.calls),
      figure(number(now.today.looks), 'looks today'),
      figure(number(now.today.opened), 'decisions today'),
      now.today.faults > 0 && figure(number(now.today.faults), now.today.faults === 1 ? 'fault today' : 'faults today', undefined, true)),
    h('nav', h('button.button', { onclick: () => go('all'), 'aria-pressed': shown.view === 'all' }, 'Agents'), h('button.button', { onclick: () => go('marks'), 'aria-pressed': shown.view === 'marks' }, 'Marks')),
  )
}

// --- What it does this moment ---

const ago = (iso) => { const span = h('span.ticks', { 'data-since': iso }); tick(span); return span }
const tick = (span) => { span.textContent = `${Math.max(0, (Date.now() - Date.parse(span.dataset.since)) / 1000).toFixed(1)} s` }
setInterval(() => { for (const one of document.querySelectorAll('#mind [data-since]')) tick(one) }, 200)
const and = (names, most = 4) => { const all = [...new Set(names)], shown = all.slice(0, most), left = all.length - shown.length; return left ? `${shown.join(', ')} and ${left} more` : shown.length > 1 ? `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}` : shown[0] }

/** How the time to its first word went, the longest first. */
function tookSaid(took, said) {
  const most = took.parts.filter((one) => one.ms >= 100).sort((a, b) => b.ms - a.ms).slice(0, 3)
  return h('p.took', h('b', took.without ? `It began to say it after ${took.ms < 1000 ? 'less than a second' : took1(took.ms)}` : `You heard it after ${took1(took.ms)}`), most.length > 0 && `: ${most.map((one) => `${one.what[0].toLowerCase()}${one.what.slice(1)} ${took1(one.ms)}`).join(', ')}`,
    took.early >= 100 && `. It had begun ${took1(took.early)} before you were done`, '. ', said.mark ? markOf(said) : h('button.link', { id: 'was-wrong', onclick: () => { pressed = said.id; go('step', said.id) } }, 'Was it wrong?'))
}
const took1 = (ms) => `${(ms / 1000).toFixed(1)} s`

function drawMind() {
  const mind = $('mind')
  mind.hidden = !now || link === 'over' || (now.chief !== 'ready' && now.chief !== 'starting')
  if (mind.hidden) return
  const { doing, thoughts, exchange } = now
  const looks = doing.filter((step) => step.kind === 'look'), others = doing.filter((step) => step.kind === 'check' || step.kind === 'think')
  const listens = doing.find((step) => step.kind === 'heard'), says = doing.find((step) => step.kind === 'said')
  // Its answer is on the other side. A thought that goes on behind one is not.
  const heard = exchange?.heard, answers = !exchange?.said && heard && Date.now() - Date.parse(heard.at) < 90_000
  const behind = doing.filter((step) => step.kind === 'talk' && !answers && !step.early)
  const line = (said, step) => h('li', h('span.beat'), h('span', said), ago(step.at))
  const last = thoughts[0]
  const left = h('div', h('h2', looks.length ? `Looking at ${count(looks.length, 'agent')}, three times each` : 'Thinking about'),
    h('ul.doing', looks.length > 0 && line(and(looks.map((step) => nameOf(step.agent))), looks[0]), [...others, ...behind].map((step) => line(step.title, step)),
      !looks.length && !others.length && !behind.length && h('li.idle', now.chief === 'starting' ? 'Reading your agents' : last ? `Nothing this moment. The last look was at ${when(last.at)}.` : 'Nothing yet. It looks when an agent stops.')),
    thoughts.length > 0 && h('ul.made', { 'aria-label': 'What it last made of an agent' }, thoughts.map((step) => h('li', h('button', { onclick: () => go('step', step.id), title: step.title }, pips(step.runs), h('span.name', nameOf(step.agent)), h('span.why', (step.runs.find((run) => run.bring === (bringing(step) >= 2) && run.why) ?? step.runs.find((run) => run.why))?.why ?? step.title))))))
  const words = (step) => [step.tone && toneOf(step.tone), h('button.link', { onclick: () => go('step', step.id), style: { color: 'inherit' } }, `“${step.words ?? step.title}”`)]
  // A pause: these may be all their words, and it thinks on them already.
  const paused = listens?.title.startsWith('They paused: ') && listens.title.slice('They paused: '.length), begun = doing.some((step) => step.early === 'begun')
  const right = h('div', h('h2', now.talk ? [now.talk.began === 'chief' ? 'In a talk Chief began ' : 'In a talk you began ', ago(now.talk.at)] : listens || answers || says ? 'Talking' : exchange ? `Last said, ${when((exchange.said ?? heard).at)}` : 'Talk'),
    listens || exchange ? h('dl.last',
      listens ? [h('dt', 'You'), h('dd.live', h('span.beat.speech'), paused ? `“${paused}” …` : 'Listening', ' ', ago(listens.at))] : heard && [h('dt', 'You'), h('dd', words(heard))],
      listens && begun && [h('dt', 'Chief'), h('dd.live', h('span.beat'), 'Thinks on it already')],
      !listens && [h('dt', 'Chief'), exchange.said ? h('dd.chief', words(exchange.said)) : answers ? h('dd.live', h('span.beat'), 'Thinking of an answer', ' ', ago(new Date(Date.parse(heard.at) + (heard.ms ?? 0)).toISOString())) : h('dd.live', 'It said nothing.')])
      : h('p.soft', 'Nothing was said yet. Touch the light, or speak to it.'),
    !listens && says && says.id === exchange?.said?.id ? h('p.took', says.spent ? 'It says it now.' : 'Its voice is being made.') : !listens && exchange?.took && tookSaid(exchange.took, exchange.said))
  mind.replaceChildren(left, right)
}

// --- The stream ---

const markOf = (step) => step.mark && h(`span.marked.${step.mark.right ? 'yes' : 'no'}`, step.mark.right ? 'Right' : 'Wrong')
/** The tone Chief says it in: for its voice, not a word of it. */
const toneOf = (tone) => h('span.tone', { title: 'The tone it is said in' }, tone)
const pips = (runs) => h('span.pips', { role: 'img', 'aria-label': `${runs.filter((run) => run.bring).length} of ${runs.length} would bring it`, title: `${runs.filter((run) => run.bring).length} of ${runs.length} would bring it` },
  runs.map((run) => (run.failed !== undefined ? h('span.pip.failed', '×') : h(run.bring ? 'span.pip.bring' : 'span.pip'))))

function row(step, { inside = false, date = false, open = () => go('step', step.id) } = {}) {
  const name = step.agent && nameOf(step.agent)
  const title = step.title || '(no title)'
  return h(`button.row.${step.kind}${PERSON.has(step.kind) ? '.person' : ''}${leaves(step) ? '.quiet' : ''}${inside ? '.inside' : ''}${underWay(step) ? '.under-way' : ''}`,
    { onclick: open, 'data-step': step.id, 'aria-current': shown.step === step.id },
    h('time', { dateTime: step.at, title: new Date(step.at).toLocaleString() }, date ? when(step.at) : clock(step.at)), h('span.kind', KINDS[step.kind] ?? step.kind),
    h('span.title', step.tone && toneOf(step.tone), title, name && !title.includes(name) && h('span.who', ` · ${name}`), step.kind === 'held' && step.code && h('span.who', ` · ${step.code}`), step.again && h('span.who', ' · again'), step.early && h('span.who', ` · ${EARLY[step.early]}`)),
    h('span.side', step.kind === 'look' && step.runs?.length ? pips(step.runs) : null, step.ms !== undefined && h('span', took(step.ms)), markOf(step)))
}

function foldRow(group, key) {
  const looked = new Set(group.filter((step) => step.kind === 'look').map((step) => step.agent)).size
  const split = group.filter((step) => step.kind === 'look' && bringing(step) === 1).length
  const wrote = new Set(group.filter((step) => step.kind === 'message').map((step) => step.agent)).size
  const open = unfolded.has(key)
  return h('button.row.fold', { 'aria-expanded': open, 'data-fold': key, onclick: () => { if (open) unfolded.delete(key); else unfolded.add(key); drawRows() } },
    h('time', clock(group[0].at)), h('span.kind', 'Quiet'),
    h('span.title', looked ? `Looked at ${count(looked, 'agent')}, nothing for you` : wrote ? `${count(wrote, 'agent')} stopped, nothing for you` : 'Kept its notes', split > 0 && h('span.who', ` · ${split} not all agreed`)),
    h('span.side', number(group.length)))
}

/** A talk is one line of the stream, where its newest step stands: its steps under it once it is opened. */
function talkRow(id, its) {
  const talk = known.get(id), turns = its.filter((step) => (step.kind === 'heard' || step.kind === 'said') && step.words), open = unfolded.has(id), newest = its[0] ?? talk
  const first = turns.at(-1)
  return h('button.row.conversation.person', { 'aria-expanded': open, 'data-fold': id, onclick: () => go('talk', id) },
    h('time', clock((talk ?? its.at(-1)).at)), h('span.kind', 'Talk'),
    h('span.title', talk ? (talk.began === 'chief' ? 'Chief began' : 'You began') : 'You talked', first && `: “${first.words}”`, h('span.who', ` · ${count(turns.length, 'turn')}`, talk?.ended && `, ${ENDED[talk.ended]}`)),
    h('span.side', talk?.ms !== undefined ? long(talk.ms) : !talk?.ended && now?.talk?.id === id ? h('span.beat.speech') : null,
      h('span.open', { role: 'button', title: open ? 'Fold its steps' : 'Show its steps', onclick: (event) => { event.stopPropagation(); if (open) unfolded.delete(id); else unfolded.add(id); drawRows() } }, open ? '▾' : '▸')))
}
/** The steps with each talk's taken together: `{ talk, its }` in the place of its newest. */
function flowOf(all) {
  const talks = new Map(), flow = []
  for (const step of all) {
    const id = step.kind === 'conversation' ? step.id : step.talk
    if (!id) { flow.push(step); continue }
    let block = talks.get(id)
    if (!block) { block = { talk: id, its: [], at: step.at }; talks.set(id, block); flow.push(block) }
    if (step.kind !== 'conversation') block.its.push(step)
  }
  return flow
}

function drawRows(state) {
  const rows = $('rows'), at = rows.scrollTop
  const focus = document.activeElement?.closest?.('#rows') ? document.activeElement.dataset : null
  if (!waiting || at <= 60) { waiting = 0; $('fresh').hidden = true }
  const out = []
  let day = ''
  const fold = !filtered(), flow = fold || filter.kinds.includes('conversation') ? flowOf(steps) : steps
  for (let i = 0; i < flow.length;) {
    const step = flow[i]
    if (dayOf(step.at) !== day) { day = dayOf(step.at); out.push(h('.day', dayName(step.at))) }
    if (step.its) {
      out.push(talkRow(step.talk, step.its))
      if (unfolded.has(step.talk)) for (const one of step.its) out.push(row(one, { inside: true }))
      i += 1
      continue
    }
    let end = i
    while (fold && end < flow.length && !flow[end].its && leaves(flow[end]) && dayOf(flow[end].at) === day) end += 1
    if (end - i > 1) {
      const group = flow.slice(i, end), key = group.at(-1).id
      out.push(foldRow(group, key))
      if (unfolded.has(key)) for (const one of group) out.push(row(one, { inside: true }))
      i = end
    } else { out.push(row(step)); i += 1 }
  }
  if (failed) out.push(h('.empty', h('h2', 'The steps could not be read'), h('p', failed), h('button.button', { onclick: () => load() }, 'Try again')))
  else if (!steps.length && state !== 'loading') {
    out.push(filtered() ? h('.empty', h('h2', 'No step is like that'), h('button.button', { onclick: clear }, 'Show all'))
      : h('.empty', h('h2', 'No steps yet'), h('p', now?.chief === 'ready' ? 'The next agent that stops is the first one here.' : 'They come once Chief runs with a Harness Pro.')))
  } else if (more || state === 'loading') out.push(h('.empty.small', { id: 'end' }, steps.length ? 'Earlier steps' : 'Reading the steps'))
  rows.replaceChildren(...out)
  rows.scrollTop = at
  if (focus) [...rows.querySelectorAll('button')].find((one) => (focus.step ? one.dataset.step === focus.step : focus.fold && one.dataset.fold === focus.fold))?.focus({ preventScroll: true })
  if (more && state !== 'loading' && $('end')) end.observe($('end'))
}
const end = new IntersectionObserver((seen) => { if (seen.some((one) => one.isIntersecting)) { end.disconnect(); if (more) void load(true) } }, { rootMargin: '300px' })

// --- The filter ---

function drawAgents() {
  const select = $('agent')
  const all = [...now.agents].sort((a, b) => a.name.localeCompare(b.name))
  select.replaceChildren(h('option', { value: '' }, 'Every agent'), ...all.map((agent) => h('option', { value: agent.id }, agent.name)))
  if (filter.agent && !agentOf(filter.agent)) select.append(h('option', { value: filter.agent }, nameOf(filter.agent)))
  select.value = filter.agent
}
function drawFilter() {
  $('kinds').replaceChildren(
    h('button.chip', { 'aria-pressed': !filter.kinds.length, onclick: () => choose({ kinds: [] }) }, 'All'),
    ...FILTERS.map(([name, kinds]) => h('button.chip', { 'aria-pressed': filter.kinds.join() === kinds.join(), onclick: () => choose({ kinds: filter.kinds.join() === kinds.join() ? [] : kinds }) }, name)))
  $('chosen').replaceChildren(...(filter.decision ? [h('button.chip', { onclick: () => choose({ decision: '' }), title: 'Show the others too' }, `Decision ${filter.decision} ×`)] : []))
  $('agent').value = filter.agent
  if ($('words').value.trim() !== filter.words) $('words').value = filter.words
}
function choose(change) { Object.assign(filter, change); drawFilter(); $('rows').scrollTop = 0; void load() }
function clear() { choose({ agent: '', kinds: [], decision: '', words: '' }) }

// --- Texts ---

/** One line with its `code` and **bold**. */
function inline(line) {
  const out = []
  let from = 0
  for (const found of line.matchAll(/`([^`\n]+)`|\*\*([^*\n]+)\*\*/g)) {
    out.push(line.slice(from, found.index), found[1] !== undefined ? h('code', found[1]) : h('b', found[2]))
    from = found.index + found[0].length
  }
  out.push(line.slice(from))
  return out.filter((one) => one !== '')
}
const cells = (line) => line.trim().replace(/^\||\|$/g, '').split('|').map((one) => one.trim())
const table = ([top, , ...rest]) => h('.scroll', h('table.plain', h('thead', h('tr', cells(top).map((one) => h('th', inline(one))))), h('tbody', rest.map((line) => h('tr', cells(line).map((one) => h('td', inline(one))))))))
/** An agent's Markdown, as far as it helps reading: headings, lists, code and tables; every other line as it is. */
function prose(text) {
  const box = h('.text'), lines = text.replace(/\r/g, '').split('\n')
  let plain = []
  const flush = () => { const said = plain.join('\n').replace(/^\n+|\n+$/g, ''); if (said) for (const part of said.split(/\n{2,}/)) box.append(h('p', inline(part))); plain = [] }
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    if (/^\s*(```|~~~)/.test(line)) {
      flush()
      const fence = line.trim().slice(0, 3), code = []
      for (i += 1; i < lines.length && !lines[i].trim().startsWith(fence); i += 1) code.push(lines[i])
      box.append(h('pre', code.join('\n')))
    } else if (/^#{1,6} /.test(line)) { flush(); box.append(h('h4', inline(line.replace(/^#+ /, '')))) } else if (/^=== /.test(line)) { flush(); box.append(h('h4.who', line.slice(4))) } else if (/^#\d+ · /.test(line)) { flush(); box.append(h('p.said', inline(line))) } else if (/^\s*\|/.test(line)) {
      flush()
      const block = [line]
      while (/^\s*\|/.test(lines[i + 1] ?? '')) block.push(lines[i += 1])
      // A table of the agent's, or its words as Chief marks them for the model: a bar before every line.
      box.append(/^\s*\|[\s:|-]+\|\s*$/.test(block[1] ?? '') && !block[1].startsWith('| |') ? table(block) : h('blockquote', prose(block.map((one) => one.replace(/^\s*\| ?/, '')).join('\n'))))
    } else if (/^\s*[-*•] /.test(line)) {
      flush()
      const list = h('ul')
      for (; i < lines.length && /^\s*[-*•] /.test(lines[i]); i += 1) list.append(h('li', inline(lines[i].replace(/^\s*[-*•] /, ''))))
      i -= 1
      box.append(list)
    } else plain.push(line)
  }
  flush()
  return box
}
function parsed(text) {
  const from = text.indexOf('{'), to = text.lastIndexOf('}')
  if (from < 0 || to < from || text.slice(0, from).replace(/```(json)?/g, '').trim() || text.slice(to + 1).replace(/```/g, '').trim()) return null
  try { const value = JSON.parse(text.slice(from, to + 1)); return value && typeof value === 'object' && !Array.isArray(value) ? value : null } catch { return null }
}
const label = (key) => { const said = key.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g, ' ').toLowerCase(); return said[0].toUpperCase() + said.slice(1) }
function plainValue(value) {
  if (value === null || value === undefined || value === '') return h('span.faint', 'none')
  if (typeof value === 'boolean') return value ? 'yes' : 'no'
  if (Array.isArray(value)) return value.length ? h('ul', value.map((one) => h('li', plainValue(one)))) : h('span.faint', 'none')
  if (typeof value === 'object') return fields(value)
  return typeof value === 'string' ? prose(value) : String(value)
}
const fields = (value) => h('dl.fields', Object.entries(value).flatMap(([key, one]) => [h('dt', label(key)), h('dd', plainValue(one))]))
const readable = (text) => { const value = parsed(text); return value ? fields(value) : prose(text) }

/** What the person opened stays open when the step is drawn again. */
const openTexts = new Set()
/** A whole text: short of itself until asked for, and as it was written when asked for that. */
function whole(text, key, { raw = true, short = 1_400 } = {}) {
  const box = h('div')
  const draw = () => {
    const all = openTexts.has(key), asIs = openTexts.has(`${key} raw`)
    const long = text.length > short || text.split('\n').length > 18
    const flip = (name) => () => { if (openTexts.has(name)) openTexts.delete(name); else openTexts.add(name); draw() }
    box.replaceChildren(h(long && !all ? 'div.clamp' : 'div', asIs ? h('.raw', text) : readable(text)),
      ...(long || raw ? [h('.more', long && h('button.link', { onclick: flip(key) }, all ? 'Show less' : `Show all ${number(text.length)} letters`), raw && h('button.link', { onclick: flip(`${key} raw`) }, asIs ? 'Readable' : 'As written'))] : []))
  }
  draw()
  return box
}

// --- A step ---

const part = (title, about, ...inside) => h('section.part', h('h3', title, about && h('span.soft', about)), inside)
const codeLines = (code) => h('ul.code', code.map((line) => h('li', inline(line))))
const runAbout = (run) => [took(run.ms), run.tokens !== undefined && count(run.tokens, 'token')].filter(Boolean).join(' · ')
const verdict = (run) => (run.failed !== undefined ? h('span.verdict.failed', h('span.pip.failed', '×'), `No answer: ${run.failed}`)
  : run.bring === undefined ? null : h(`span.verdict.${run.bring ? 'bring' : 'leave'}`, h(run.bring ? 'span.pip.bring' : 'span.pip'), run.bring ? 'Bring it' : 'Leave it'))
const judged = (run) => { const said = parsed(run.out ?? ''); return { ...run, said, bring: typeof said?.bring === 'boolean' ? said.bring : undefined } }

const ROWS = [
  ['Why', 'why'], ['Left open', 'asks'], ['If you are silent', 'if_silent'], ['Question', 'question'], ['Options', 'options'], ['Why that pick', 'pick_why'], ['Kind', 'kind'], ['It would say', 'spoken'], ['Facts', 'facts'],
]
const SAY = /<\s*say\s*>([^]*?)(?:<\s*\/\s*say\s*>|$)/i
const toned = (text) => { const found = /^\s*\[([a-z][a-z -]{1,24})\]\s*/i.exec(text); return found ? { tone: found[1].toLowerCase(), text: text.slice(found[0].length) } : { text } }
/** What of its words is for the ear: what stands between <say> and </say>. The rest it thought, and stands there. */
function spoken(out) {
  const said = [...out.matchAll(new RegExp(SAY.source, 'gi'))].map(([, words]) => words.trim()).join(' ')
  const { tone, text } = toned(said)
  return text ? h('p', { style: { 'font-size': '18px' } }, tone && toneOf(tone), `“${text}”`) : h('p.faint', 'Nothing to be heard.')
}
function compare(runs) {
  const names = runs.map((_, i) => `Look ${i + 1}`)
  const cell = (run, key) => {
    const value = run.said?.[key]
    if (!run.said) return h('span.faint', '–')
    if (key === 'options' && Array.isArray(value) && value.length) return h('ol', value.map((one, i) => h(i === run.said.pick ? 'li.picked' : 'li', String(one), i === run.said.pick && h('span.soft', ' · its pick'))))
    return plainValue(value)
  }
  const differ = (key) => {
    const said = runs.filter((run) => run.said).map((run) => (key === 'options' ? `${run.said.options?.length ?? 0} ${run.said.pick ?? ''}` : run.said[key]))
    return (key === 'kind' || key === 'options') && runs.filter((run) => run.bring).length > 1 && new Set(said).size > 1
  }
  const split = new Set(runs.map((run) => run.bring)).size > 1
  const shownRows = ROWS.filter(([, key]) => runs.some((run) => { const value = run.said?.[key]; return Array.isArray(value) ? value.length : value }))
  return h('table.compare', h('tbody',
    h(split ? 'tr.differs' : 'tr', h('th', 'Verdict'), runs.map((run, i) => h('td', { 'data-look': names[i] }, verdict(run) ?? 'Not to be read', h('div.soft.small', runAbout(run))))),
    shownRows.map(([name, key]) => h(differ(key) ? 'tr.differs' : 'tr', h('th', name), runs.map((run, i) => h('td', { 'data-look': names[i] }, cell(run, key)))))))
}

let marksGoing = Promise.resolve()
/** The step whose Wrong was pressed on another side of the page. */
let pressed = ''

/** Where something wrong went wrong: what code found first, and the others to choose from. */
function causeBox(step, choose) {
  const { mark, causes = [] } = step
  if (!mark || mark.right) return null
  const is = mark.cause ?? causes[0]
  if (!is) return null
  const of = causes.find((one) => one.what === is.what) ?? is
  return h('section.cause', { 'aria-label': 'Where it went wrong' },
    h('p', h('b', CAUSES[is.what]), h('span.soft', is.by === 'person' ? ' · as you say' : ' · as far as code can tell')),
    h('p', of.text, ' ', of.step && of.step !== step.id && h('button.link', { onclick: () => go('step', of.step) }, 'Show the step')),
    h('div.choose', { role: 'group', 'aria-label': 'Or was it' }, Object.entries(CAUSES).map(([what, name]) => h('button.chip', { 'aria-pressed': what === is.what, title: causes.find((one) => one.what === what)?.text, onclick: () => choose(what) }, name))))
}

function marking(step) {
  const { mark } = step
  const note = h('input', { id: 'note', type: 'text', placeholder: 'Why, for whoever fixes it', 'aria-label': 'Note', value: mark?.note ?? '', maxLength: 2000, hidden: !mark })
  const cause = h('div.why-wrong')
  const showCause = () => cause.replaceChildren(...[causeBox(step, (what) => say(false, what))].filter(Boolean))
  const say = async (right, what) => {
    // First: with the person in the note, what comes meanwhile does not draw this again.
    if (note.hidden) { note.hidden = false; note.focus() }
    // As they said it, before the answer is back: the note that follows is about this. And one after another.
    step.mark = { ...step.mark, right, note: note.value }
    yes.setAttribute('aria-pressed', right); no.setAttribute('aria-pressed', !right)
    const said = { step: step.id, right, note: note.value, ...(what ? { cause: what } : {}) }
    const answer = await (marksGoing = marksGoing.catch(() => {}).then(() => ask({ mark: said }))).catch((error) => ({ error: error.message }))
    told.textContent = answer.error ?? 'Kept'
    if (answer.error) return
    const now = await ask({ get: 'step', id: step.id }).catch(() => ({}))
    if (now.mark) { step.mark = now.mark; step.causes = now.causes }
    showCause()
  }
  const yes = h('button.button.right', { id: 'right', 'aria-pressed': mark?.right === true, onclick: () => say(true) }, 'Right')
  const no = h('button.button.wrong', { id: 'wrong', 'aria-pressed': mark?.right === false, onclick: () => say(false) }, 'Wrong')
  const told = h('span.soft.small', { role: 'status' }, mark && 'Kept')
  note.addEventListener('change', () => say(step.mark?.right ?? true))
  note.addEventListener('keydown', (event) => { if (event.key === 'Enter') note.blur() })
  showCause()
  if (pressed === step.id) { pressed = ''; if (mark?.right !== false) setTimeout(() => say(false)) }
  return { acts: [yes, no, note, told], cause }
}

function head(step, ...acts) {
  const tokens = step.runs?.reduce((sum, run) => sum + (run.tokens ?? 0), 0)
  return h('.head',
    h('.meta', h('span', KINDS[step.kind] ?? step.kind), h('span', when(step.at)), step.ms !== undefined && h('span', `took ${took(step.ms)}`), tokens > 0 && h('span', count(tokens, 'token')),
      step.agent && h('button.link', { onclick: () => go('agent', step.agent) }, nameOf(step.agent))),
    h('h2', step.title), h('.acts', acts))
}

/** What went in, what it thought, what it wrote and what code did with it: a step's four parts. */
function parts(step) {
  const runs = (step.runs ?? []).map(judged), looks = runs.length > 1 || runs.some((run) => run.bring !== undefined)
  const out = [], key = step.id
  const heardIn = step.kind === 'said' ? toned(step.in ?? '') : { text: step.in }
  if (step.in !== undefined) out.push(part(WENT_IN[step.kind] ?? 'What went in', step.prompt && `with the standing prompt of ${PROMPTS[step.prompt] ?? step.prompt}`, h('.card', heardIn.tone && toneOf(heardIn.tone), whole(heardIn.text, `${key} in`))))
  if (runs.length) {
    const each = (run, i) => (looks && runs.length > 1 ? h('header.soft.small', `Look ${i + 1} · `, run.bring === undefined ? 'no answer' : run.bring ? 'bring it' : 'leave it') : null)
    const thought = runs.some((run) => run.thought)
    out.push(part('What it thought', !thought && (step.kind === 'talk' ? 'It answers at once, with no thinking first.' : 'It gave no thoughts.'), thought && h('.columns', { style: { '--of': runs.length } }, runs.map((run, i) => h('.card', each(run, i), run.thought ? whole(run.thought, `${key} thought ${i}`, { raw: false, short: 900 }) : h('span.faint', 'Nothing'))))))
    const tools = runs.flatMap((run) => run.tools ?? [])
    if (tools.length) out.push(part('What it used', count(tools.length, 'call'), h('.card', tools.map((tool, i) => h('details.tool', { open: openTexts.has(`${key} tool ${i}`), ontoggle: (event) => { if (event.target.open) openTexts.add(`${key} tool ${i}`); else openTexts.delete(`${key} tool ${i}`) } },
      h('summary', h('b', tool.name), ' ', h('span.soft', `${given(tool.in)} · ${took(tool.ms)}`)), h('h4.soft.small', 'Asked'), whole(tool.in, `${key} tool ${i} in`), h('h4.soft.small', 'Got'), whole(tool.out, `${key} tool ${i} out`))))))
    const speaks = step.kind === 'talk' && runs.some((run) => SAY.test(run.out ?? ''))
    out.push(part(speaks ? 'What it said' : 'What it wrote', runs.length === 1 ? runAbout(runs[0]) : null, h('.card', looks ? compare(runs) : runs.map((run, i) => [runs.length > 1 && h('p.soft.small', `Asked ${i ? 'again' : 'first'} · ${runAbout(run)}`), run.failed !== undefined && h('p', verdict(run)), speaks ? spoken(run.out) : run.out ? whole(run.out, `${key} out ${i}`) : run.failed === undefined && h('span.faint', 'Nothing')])),
      (looks || step.kind === 'talk') && h('.more', h('button.link', { onclick: (event) => { const box = h('.columns', { style: { '--of': runs.length } }, runs.map((run) => h('.card.raw', run.out || '(nothing)'))); event.target.parentElement.replaceWith(box) } }, 'As written'))))
  } else if (underWay(step)) out.push(part('What it thought', 'It is at it now.'))
  if (step.took) {
    const most = Math.max(...step.took.parts.map((one) => one.ms))
    out.push(part('Where the time went', step.took.without ? 'from your last word until its words went to the voice' : `${took1(step.took.ms)} from your last word to its first`, h('.card', h('.times', step.took.parts.map((one) => [h('span', one.what), h('span.bar', h('i', { style: { width: `${100 * one.ms / most}%` } })), h('span.ms', took1(one.ms))])))))
  }
  if (step.code?.length) out.push(part('What code did with it', null, h('.card', codeLines(step.code))))
  return out
}

/** What a tool was given, in a line. */
function given(text) {
  const value = parsed(text)
  const said = value ? Object.entries(value).map(([key, one]) => `${key.replace(/_/g, ' ')}: ${typeof one === 'string' ? one : JSON.stringify(one)}`).join(', ') : text
  return said.length > 140 ? `${said.slice(0, 140)}…` : said
}

async function stepView(id) {
  const [step, story] = await Promise.all([ask({ get: 'step', id }), ask({ get: 'story', of: id })])
  if (step.error) return [h('.empty', h('h2', step.error), h('p', 'Steps are kept for seven days.'))]
  if (step.kind === 'conversation') return talkView(id)
  const others = story.steps?.filter((one) => one.id !== id) ?? []
  const marks = MARKABLE.has(step.kind) && marking(step)
  shown.ids = new Set([id])
  return [
    head(step, marks && marks.acts, story.decision ? h('button.button', { onclick: () => go('story', story.decision.id) }, `Story of ${story.decision.id}`) : others.length > 0 && h('button.button', { onclick: () => go('story', id) }, 'Its story'), step.talk && h('button.button', { onclick: () => go('talk', step.talk) }, 'Its talk')),
    marks && marks.cause,
    step.again && h('p.began', 'It looks again. ', step.again.why, ' ', h('button.link', { onclick: () => go('step', step.again.step) }, 'The look before')),
    step.early && h('p.began', { begun: 'It thinks on a pause: these may be all their words.', stood: 'It began on a pause, before they were done. That was all they said, so it stands.', dropped: 'It began on a pause, and they went on: what it made of it is dropped.' }[step.early]),
    ...parts(step),
    others.length > 0 && part('Before and after', null, h('.list', story.steps.slice(-40).map((one) => row(one)))),
  ]
}

// --- A story ---

const HOW = { said: 'You told Chief', typed: 'You answered the agent yourself', later: 'Put off', moved_on: 'The agent went on without you' }
function decisionCard(d) {
  const open = !d.how || d.how === 'later'
  return h('.card', h('p', `“${d.spoken}”`),
    h('ol.choice', d.options.map((one, i) => h(d.call === i ? 'li.called' : 'li', h('span', one), d.call === i && h('span.tag', 'your call'), d.pick === i && h('span.tag', "Chief's pick")))),
    d.words && h('p.part', `You said: “${d.words}”`), d.why && h('p.soft', { style: { 'margin-top': '10px' } }, `Why Chief picked that: ${d.why}`),
    d.facts?.length > 0 && h('ul.facts', d.facts.map((one) => h('li', one))),
    h('p', { style: { 'margin-top': '12px' } }, h('b', open ? (isPutOff(d) ? `Put off until ${minute(d.until)}` : 'Waits for you') : `${HOW[d.how] ?? d.how}${d.called ? `, ${when(d.called)}` : ''}`), d.outcome && ` · What came of it: ${d.outcome}`))
}
const whys = (runs) => h('ul.whys', runs.map(judged).map((run) => h('li', run.failed !== undefined ? h('span.pip.failed', '×') : h(run.bring ? 'span.pip.bring' : 'span.pip'), h('span', run.failed !== undefined ? `No answer: ${run.failed}` : run.said?.why || run.said?.asks || (run.bring ? 'Bring it' : 'Leave it')))))

async function storyView(of) {
  const story = await ask({ get: 'story', of })
  if (story.error || (!story.steps.length && !story.decision)) return [h('.empty', h('h2', 'That story is no longer kept'), h('p', 'Steps are kept for seven days.'))]
  const steps = await Promise.all(story.steps.slice(0, 60).map((step) => ask({ get: 'step', id: step.id }).then((full) => ({ ...step, ...(full.error ? {} : full) }))))
  const d = story.decision, last = steps.at(-1)
  shown.ids = new Set(steps.map((step) => step.id))
  const inner = (step) => {
    if (step.kind === 'look') return [step.runs && whys(step.runs), step.code?.length && codeLines(step.code)]
    if (step.kind === 'check') return [judged(step.runs?.[0] ?? { out: '' }).said?.why && h('p', judged(step.runs[0]).said.why), step.code?.length && codeLines(step.code)]
    if (step.kind === 'think') return [step.code?.length && codeLines(step.code)]
    return [step.in && !step.title.includes(step.in.trim()) && whole(step.in, `story ${step.id}`, { raw: false, short: 420 }), step.kind === 'talk' && step.runs?.[0]?.out && !step.title.includes(step.runs[0].out.trim()) && whole(step.runs[0].out, `story ${step.id} out`, { raw: false, short: 420 }), step.code?.length && codeLines(step.code)]
  }
  return [
    h('.head', h('.meta', h('span', d ? `Decision ${d.id}` : 'A story'), h('span', when(d?.t ?? steps[0].at)), d && h('span', d.kind), (d?.agent ?? last?.agent) && h('button.link', { onclick: () => go('agent', d?.agent ?? last.agent) }, nameOf(d?.agent ?? last.agent))),
      h('h2', d ? d.question : steps[0].title), d && h('.acts', h('button.button', { onclick: () => choose({ agent: '', kinds: [], words: '', decision: d.id }) }, 'Only its steps'))),
    d && h('section.part', decisionCard(d)),
    h('ol.story', steps.map((step) => h(`li.${step.kind}${PERSON.has(step.kind) ? '.person' : ''}${step.id === of ? '.this' : ''}`, h('time', clock(step.at)), h('span.dot'),
      h('.body', h('.soft.small', KINDS[step.kind] ?? step.kind, step.ms !== undefined && ` · ${took(step.ms)}`, step.mark && ' · ', markOf(step)), h('button.link', { onclick: () => go('step', step.id) }, step.title), h('.inner', inner(step)))))),
  ]
}

// --- One talk ---

async function talkView(id) {
  const all = await ask({ get: 'talk', id })
  if (all.error) return [h('.empty', h('h2', all.error), h('p', 'Steps are kept for seven days.'))]
  const { talk, why, steps } = all
  shown.ids = new Set([id, ...steps.map((step) => step.id)])
  const isTurn = (step) => (step.kind === 'heard' || step.kind === 'said') && step.words !== undefined
  const turns = steps.filter(isTurn)
  const isOn = !talk.ended && now?.talk?.id === id
  const turn = (step) => {
    const mine = step.kind === 'said', answered = mine || steps.some((one) => one.from?.includes(step.id) && one.early !== 'dropped')
    return h(`li.${step.kind}${mine ? '' : '.person'}`, h('time', clock(step.at)), h('span.dot'), h('.body',
      h('.soft.small', mine ? 'Chief' : 'You', step.ms !== undefined && ` · ${took(step.ms)}`, step.took && ` · heard after ${took1(step.took.ms)}`, step.mark && ' · ', markOf(step)),
      h('p.turn', step.tone && toneOf(step.tone), h('button.link', { onclick: () => go('step', step.id), style: { color: 'inherit' } }, step.words)),
      !answered && step.code && h('ul.code', h('li', inline(step.code)))))
  }
  // What else came of it, between the turns: what was sent, decided, put off or went wrong.
  const other = (step) => h(`li.${step.kind}`, h('time', clock(step.at)), h('span.dot'), h('.body', h('.soft.small', KINDS[step.kind] ?? step.kind), h('button.link', { onclick: () => go('step', step.id) }, step.title)))
  const slow = turns.filter((step) => step.took).sort((a, b) => b.took.ms - a.took.ms)[0]
  return [
    h('.head', h('.meta', h('span', 'Talk'), h('span', when(talk.at)), talk.ms !== undefined && h('span', long(talk.ms)), h('span', count(turns.length, 'turn')), slow && h('span', `slowest answer ${took1(slow.took.ms)}`)),
      h('h2', talk.began === 'chief' ? 'Chief began a talk' : 'You began a talk')),
    why.length > 0 && part('Why it began', null, h('.card', codeLines(why))),
    h('ol.story', steps.filter((step) => isTurn(step) || ['sent', 'decision', 'touch', 'rule', 'fault'].includes(step.kind)).map((step) => (isTurn(step) ? turn(step) : other(step))),
      h('li.this', talk.ms !== undefined && h('time', clock(new Date(Date.parse(talk.at) + talk.ms).toISOString())), h('span.dot'), h('.body', h('b', talk.ended ? `Over: ${ENDED[talk.ended]}.` : isOn ? 'It is on. The microphone is open.' : 'Its end was not written down: Chief ended in it.')))),
  ]
}

// --- Why not ---

async function agentView(id) {
  const [why, story] = await Promise.all([ask({ get: 'why', agent: id }), ask({ get: 'steps', filter: { agent: id }, limit: 60 })])
  if (why.error) return [h('.empty', h('h2', why.error))]
  const { agent, message, look } = why
  shown.ids = new Set([...story.steps.map((step) => step.id), look?.id])
  const wrote = message && h('.card', h('p.soft.small', { style: { 'margin-bottom': '6px' } }, when(message.at)), whole(message.text, `why ${id} message`))
  return [
    h('.head', h('.meta', h('span', agent.engine), h('span', agent.machine), h('span', `${agent.state}, ${since(agent.at)}${since(agent.at) === 'now' ? '' : ' ago'}`)), h('h2', agent.name),
      h('.acts', h('button.button', { onclick: () => choose({ agent: id, kinds: [], decision: '', words: '' }) }, 'Only its steps'), look && h('button.button', { onclick: () => go('step', look.id) }, 'The last look'))),
    h(`.big-why.${agent.why.is}`, whySaid({ ...agent.why, because: undefined }), look?.runs && agent.why.step && agent.why.is !== 'working' && agent.why.is !== 'unseen' && whys(look.runs)),
    look?.code?.length > 0 && part('What code did with it', `the look at ${when(look.at)}`, h('.card', codeLines(look.code))),
    part('Its last words', null, wrote ?? h('p.soft', 'It has written nothing yet.')),
    story.steps.length > 0 && part('Its steps', null, h('.list', story.steps.map((step) => row(step, { date: dayOf(step.at) !== new Date().toDateString() })))),
  ]
}

const whySaid = (why) => [why.is === 'later' && `Put off until ${minute(why.until)}:`, why.text, why.because].filter(Boolean).join(' ')

// --- Every agent ---

const RANK = ['waits', 'later', 'held', 'fault', 'looking', 'left', 'unseen', 'answered', 'working']
let finding = ''
function allView() {
  if (!now) return [h('.empty', 'Opening')]
  const list = h('ul.agents')
  const draw = () => {
    const words = finding.toLowerCase().split(/\s+/).filter(Boolean)
    const all = now.agents.filter((agent) => words.every((word) => `${agent.name} ${agent.machine} ${agent.engine} ${agent.why.text} ${agent.why.because ?? ''}`.toLowerCase().includes(word)))
      .sort((a, b) => RANK.indexOf(a.why.is) - RANK.indexOf(b.why.is) || b.at.localeCompare(a.at))
    list.replaceChildren(...all.map((agent) => h('li', h(`button.${agent.why.is}`, { onclick: () => go('agent', agent.id), title: `${agent.engine} on ${agent.machine}` }, h('span.name', agent.name), h('span.is', whySaid(agent.why)), h('span.faint.small', since(agent.at))))))
    list.hidden = !all.length
  }
  draw()
  const put = now.waiting.filter(isPutOff), waits = now.waiting.filter((one) => !isPutOff(one))
  // As the Pro has them: its topic, its agent, and why it stands there and no talk was begun about it.
  const line = (d, is, said, at) => h('li', h(`button.${is}`, { onclick: () => go('story', d.id) }, h('span.name', d.topic ?? d.agent, d.topic && h('span.of', d.agent)), h('span.is', said, d.why && h('span.reason', d.why), d.held && is === 'waits' && h('span.reason', `No talk begun: ${d.held.why}`)), h('span.faint.small', at)))
  return [
    waits.length > 0 && h('section.part.first', h('h3', 'Waits for you', now.listed && h('span.soft', `in the Pro's order, sent at ${when(now.listed)}`)), h('ul.agents', waits.map((d) => line(d, 'waits', d.question, since(d.t))))),
    put.length > 0 && h('section.part', { className: waits.length ? 'part' : 'part first' }, h('h3', 'Put off'), h('ul.agents', put.map((d) => line(d, 'later', d.question, `until ${minute(d.until)}`)))),
    h('section.part', { className: now.waiting.length ? 'part' : 'part first' }, h('header', h('h3', 'What Chief made of each agent'), now.agents.length > 8 && h('input.find', { id: 'find', type: 'search', placeholder: 'Find an agent', 'aria-label': 'Find an agent', value: finding, oninput: (event) => { finding = event.target.value; draw() } })),
      now.agents.length ? list : h('p.soft', 'Chief knows of no agent yet.')),
    now.page.trim() && part("Chief's page", 'what it holds in mind between its turns', h('.card', whole(now.page, 'page'))),
  ]
}

async function marksView() {
  const marks = await ask({ get: 'marks' })
  if (!marks.length) return [h('.head', h('h2', 'Marks')), h('.empty', h('h2', 'Nothing marked yet'), h('p', 'Open a look, a decision or an answer and say Right or Wrong. Chief is tested and trained on it.'))]
  const wrong = marks.filter((mark) => !mark.right), by = Object.keys(CAUSES).map((what) => [what, wrong.filter((mark) => mark.cause?.what === what).length]).filter(([, n]) => n)
  return [
    h('.head', h('h2', `${count(marks.length, 'mark')}, ${wrong.length} wrong`), by.length > 0 && h('p.soft', by.map(([what, n]) => `${CAUSES[what]} ${n}`).join(' · ')), h('.acts', h('a.button', { href: 'marks.jsonl', download: 'chief-marks.jsonl', style: { 'text-decoration': 'none', color: 'inherit' } }, 'Export'))),
    h('.list.part', marks.map((mark) => { const line = row({ kind: 'fault', title: 'A step no longer kept', at: mark.t, ...mark.brief, id: mark.step, mark }, { date: true }); if (mark.note || mark.cause) line.append(h('span.note', mark.cause && h('b', `${CAUSES[mark.cause.what]}${mark.note ? ': ' : ''}`), mark.note && `“${mark.note}”`)); return line })),
  ]
}

// --- Where the person is ---

const shown = { view: 'all', id: '', step: '', ids: null }
const go = (view, id) => { location.hash = view === 'all' ? '#agents' : id ? `#${view}/${encodeURIComponent(id)}` : `#${view}` }
let drawing = 0
async function drawDetail(again = false) {
  const detail = $('detail')
  // Not under the person's hands, also when they began while it was asked for.
  const isHeld = () => again && (!!detail.querySelector('#note:focus, #find:focus') || !getSelection().isCollapsed)
  if (isHeld()) return
  const turn = ++drawing, at = again ? detail.scrollTop : 0
  let inside
  try {
    inside = await ({ step: stepView, story: storyView, talk: talkView, agent: agentView, marks: marksView }[shown.view] ?? allView)(shown.id)
  } catch (error) { inside = [h('.empty', h('h2', 'This could not be read'), h('p', error.message), h('button.button', { onclick: () => drawDetail() }, 'Try again'))] }
  if (turn !== drawing || isHeld()) return
  detail.replaceChildren(h('button.button.back', { onclick: () => { location.hash = '' } }, 'Back'), ...inside.flat(Infinity).filter(Boolean))
  detail.scrollTop = at
}
function arrive() {
  const [view, id = ''] = location.hash.slice(1).split('/')
  shown.view = ['step', 'story', 'talk', 'agent', 'marks'].includes(view) ? view : 'all'
  shown.id = decodeURIComponent(id)
  shown.step = shown.view === 'step' ? shown.id : ''
  shown.ids = null
  document.body.classList.toggle('deep', !!location.hash)
  for (const one of $('rows').querySelectorAll('[data-step]')) one.setAttribute('aria-current', one.dataset.step === shown.step)
  drawNow()
  void drawDetail()
}

// --- Hands ---

let typed
$('words').addEventListener('input', () => { clearTimeout(typed); typed = setTimeout(() => choose({ words: $('words').value.trim() }), 250) })
$('agent').addEventListener('change', () => choose({ agent: $('agent').value }))
$('fresh').addEventListener('click', () => { waiting = 0; $('rows').scrollTop = 0; drawRows() })
$('rows').addEventListener('scroll', () => { if (waiting && $('rows').scrollTop <= 60) { waiting = 0; drawRows() } }, { passive: true })
addEventListener('hashchange', arrive)
addEventListener('keydown', (event) => {
  if (event.metaKey || event.ctrlKey || event.altKey) return
  const typing = event.target.matches('input, select')
  if (event.key === 'Escape') { if (typing) event.target.blur(); else if (location.hash) location.hash = ''; return }
  if (typing) return
  if (event.key === '/') { event.preventDefault(); $('words').focus() } else if (event.key === 'j' || event.key === 'k') {
    const all = [...$('rows').querySelectorAll('[data-step]')], at = all.findIndex((one) => one.dataset.step === shown.step)
    const next = all[at < 0 ? 0 : at + (event.key === 'j' ? 1 : -1)]
    if (next) { go('step', next.dataset.step); next.scrollIntoView({ block: 'nearest' }) }
  } else if (event.key === 'r') $('right')?.click()
  else if (event.key === 'w') $('wrong')?.click()
})

drawFilter()
drawNow()
arrive()
void listen()
