// The page of `harness chief watch`: one stream of events, each read from left to right: what came in, what Chief thought of
// it, what it did. It asks this command's own server and nothing else, and builds every line with textContent: what an agent
// wrote is shown, never run.
'use strict'

/** What an element may be given: nothing that is read as HTML. */
const PROPS = /^(?:on(?:click|toggle)|aria-[\w-]+|data-[\w-]+|role|title|type|value|placeholder|maxLength|hidden|open|href|download)$/
const $ = (id) => document.getElementById(id)
/** h('p.soft', {title}, 'words', node): an element with its classes, properties and children. Its properties come first and
 *  once: anything else that is no element is words, whatever a model or an agent made of it. */
function h(what, ...rest) {
  const [tag, ...classes] = what.split('.')
  const element = document.createElement(tag || 'div')
  if (classes.length) element.className = classes.join(' ')
  const isProps = (one) => typeof one === 'object' && one !== null && !(one instanceof Node) && !Array.isArray(one)
  for (const [i, one] of (isProps(rest[0]) ? [rest[0], ...rest.slice(1).flat(Infinity)] : rest.flat(Infinity)).entries()) {
    if (one === null || one === undefined || one === false || one === '') continue
    if (isProps(one)) {
      if (i > 0) { element.append(JSON.stringify(one)); continue }
      for (const [key, value] of Object.entries(one)) {
        if (value === undefined || value === null || !PROPS.test(key)) continue
        if (key.startsWith('on')) element.addEventListener(key.slice(2), value)
        else if (key.startsWith('aria-') || key.startsWith('data-') || key === 'role') element.setAttribute(key, value)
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
  if (link === 'over') throw new Error('The dashboard has ended.')
  const response = await fetch('ask', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(question) })
  if (!response.ok) throw new Error(`The dashboard answered ${response.status}.`)
  return response.json()
}

// --- Words ---

const two = (n) => String(n).padStart(2, '0')
const clock = (iso) => { const at = new Date(iso); return `${two(at.getHours())}:${two(at.getMinutes())}:${two(at.getSeconds())}` }
const dayOf = (iso) => new Date(iso).toDateString()
function dayName(iso) {
  const yesterday = new Date()
  yesterday.setDate(yesterday.getDate() - 1)
  if (dayOf(iso) === yesterday.toDateString()) return 'Yesterday'
  return new Date(iso).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })
}
const took = (ms) => (ms < 10_000 ? `${(ms / 1000).toFixed(1)} s` : ms < 90_000 ? `${Math.round(ms / 1000)} s` : `${Math.round(ms / 60_000)} min`)
const number = (n) => n.toLocaleString()
const count = (n, one, many = `${one}s`) => `${number(n)} ${n === 1 ? one : many}`
const and = (names, most = 3) => { const all = [...new Set(names)], shown = all.slice(0, most), left = all.length - shown.length; return left ? `${shown.join(', ')} and ${left} more` : shown.length > 1 ? `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}` : shown[0] ?? '' }
const isPutOff = (one) => !!one.until && Date.parse(one.until) > Date.now()

// --- What is known ---

let now = null
let link = 'opening' // opening, live, over
/** Events by id, each with its place on the page. */
const events = new Map()
/** The words of a thought while it is written, by event. */
const writing = new Map()
let more = false
let asking = 0
let unseen = 0
let opened = ''
/** Until what they type is looked for. */
let typing
/** The marks are shown in place of the stream: what comes meanwhile is there when they go back. */
let isMarks = false
const filter = { only: '', agent: '', words: '' }

const nameOf = (id) => now?.agents.find((agent) => agent.id === id)?.name ?? 'an agent that is gone'
const passes = (event) => (!filter.only || !event.quiet || event.in.who === 'you') && (!filter.agent || event.in.agent === filter.agent || event.did.some((one) => one.agent === nameOf(filter.agent)))

// --- An event, as a row ---

const TAGS = { brought: 'Brought to you', said: 'Said', sent: 'Sent', closed: 'Closed', noted: 'Noted', waits: 'Waits', failed: 'Failed' }
/** What an event is most: the colour at its side. */
const kindOf = (event) => event.did.some((one) => one.what === 'sent' && one.arrived === false) ? 'failed' : ['failed', 'brought', 'sent', 'closed', 'waits'].find((what) => event.did.some((one) => one.what === what)) ?? 'said'
/** Why nothing was done: said by itself, or only that it was so. */
const WHY = /^Nothing: /, NONE = 'Nothing you need to decide.'
/** How long ago, in one short word. */
const age = (iso) => { const minutes = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 60_000)); return minutes < 1 ? 'now' : minutes < 60 ? `${minutes}m` : minutes < 24 * 60 ? `${Math.floor(minutes / 60)}h` : `${Math.floor(minutes / 1440)}d` }

/** Its whole row filters by that agent, and says why it stands where it does. */
const agentName = (id, name) => h('button.name', { title: `Only ${name}`, onclick: (event) => { event.stopPropagation(); choose({ agent: id }) } }, name)

function came(event) {
  const { who, agent, name, text } = event.in
  const whose = who === 'agent' ? agentName(agent, name ?? nameOf(agent)) : h('span.name', who === 'you' ? (name ? `You, to ${name}` : 'You') : who === 'pro' ? 'Your Pro' : who === 'chief' ? 'Chief' : `${count(text.split(/, | and /).length + (event.in.more ? event.in.more - 1 : 0), 'agent')}, read together`)
  return h('.cell', whose, h('p', who === 'you' ? `“${text}”` : text),
    event.answers && h('p.meta', `Answers: ${event.answers.text}`))
}

function thought(event) {
  if (event.now && event.now !== 'speaking' && event.now !== 'sending') {
    return h('.cell', h('p.thinks', event.now === 'reading' ? 'Reading it ' : 'Thinking ', h('span', { 'data-since': event.at })), h('.writes', h('div', writing.get(event.id))))
  }
  const said = event.thoughts.filter((one) => one.text && !one.failed)
  const first = said.find((one) => one.led) ?? said.findLast((one) => one.bring) ?? said[0], none = event.did.find((one) => one.what === 'nothing')?.text
  if (event.quiet) {
    // What was not opened after all has its reason beside what was thought.
    const why = [first ? [first.text, first.more && ` ${count(first.more, 'agent')} more.`] : event.thoughts.some((one) => one.failed) && 'The model gave no answer.', none && none !== NONE && !(first && WHY.test(none)) && none.replace(WHY, '').replace(/^./, (letter) => letter.toUpperCase())].filter(Boolean)
    return h(event.did.every((one) => one.what === 'nothing') ? '.cell.wide' : '.cell', why.map((one) => h('p', one)))
  }
  // Of a turn of a talk the line of the wait says it.
  const ms = event.took ? 0 : event.thoughts.reduce((sum, one) => sum + (one.ms ?? 0), 0), bring = first?.bring, time = ms > 0 && h('span.soft', `${bring ? ' · ' : ''}${took(ms)}`)
  if (!first && event.in.who === 'you' && event.did.some((one) => one.what === 'closed')) return h('.cell', h('p', 'You answered it there yourself.'))
  return h('.cell', bring && h('p', `${bring[0]} of ${bring[1]} say you need to know`, time),
    first?.votes ? first.votes.map(({ yes, why }) => (yes === undefined ? h('p.soft', 'No answer came.') : h(`.vote.${yes ? 'yes' : 'no'}`, h('b', yes ? 'Yes' : 'No'), h('span', why))))
      : first && h('p', first.text, first.more && ` ${count(first.more, 'agent')} more.`),
    !first && event.thoughts.some((one) => one.failed) && h('p', 'The model gave no answer.'),
    !bring && time && h('p', time))
}

/** What Chief would pick is one mark on one of the options, and the line under them. */
const choice = ({ options, pick, why }) => [
  h('ul.options', options.map((one, i) => h(i === pick ? 'li.pick' : 'li', one, i === pick && ' · Chief would pick this'))),
  pick !== undefined && why && h('p.soft', why),
]

/** Where their wait went: a bar with each part as long as it took, and the same in words. */
function waited(parts) {
  const bar = h('.bar', { 'aria-hidden': 'true' }, parts.map(({ what }) => h(`i.${what}`)))
  parts.forEach(({ ms }, i) => { bar.children[i].style.flexGrow = ms })
  return [bar, h('p.soft', `${took(parts.reduce((sum, one) => sum + one.ms, 0))}: `, parts.map(({ what, ms, slow }, i) => [i > 0 && ' · ', h(slow ? 'span.slow' : 'span', `${what} ${took(ms)}${slow ? ', slower than usual' : ''}`)]))]
}

/** Null where there is nothing to say: what it thought has the room then. */
function did(event) {
  if (event.now && !event.did.length) return h('.cell', (event.now === 'speaking' || event.now === 'sending') && h('p.thinks', event.now === 'speaking' ? 'Speaking' : 'Sending'))
  const all = event.did.filter((one, _, all) => (event.quiet ? one.what !== 'nothing' : one.what !== 'noted' || all.length === 1))
  if (event.quiet) return all.length ? h('.cell', all.map((one) => h('p', one.text))) : null
  return h('.cell', all.map((one) => {
    const lost = one.what === 'sent' && one.arrived === false
    const tag = one.what === 'sent' ? `${lost ? 'Did not reach' : one.arrived ? 'Sent to' : 'On its way to'} ${one.agent ?? 'the agent'}` : TAGS[one.what]
    return h(`.did.${lost ? 'failed' : one.what}`, tag && h(`span.tag.${lost ? 'failed' : one.what}`, tag), h('p', one.what === 'said' || one.what === 'sent' || one.what === 'brought' ? `“${one.text}”` : one.text), one.choice && choice(one.choice))
  }), event.took && h('.took', waited(event.took)), !event.now && h('.judged', { role: 'group', 'aria-label': 'Was this right?', onclick: (press) => press.stopPropagation() }, judge({ id: event.judged, mark: event.mark }, event.id)))
}

const ENDS = { silence: 'It ended: nobody spoke for 20 s.', goodbye: 'It ended with a goodbye.', tap: 'It ended with a tap.', lost: 'It ended as your Pro went away.' }
/** A talk is one line down the left of its rows: how it ended over its newest, who began it under its first. */
const talkLine = (event) => ({
  over: event.talkEnds && h('p.talk-mark', ENDS[event.talkEnds]),
  under: event.talkBegan && h('p.talk-mark', event.talkBegan === 'you' ? 'You began' : `Chief began${event.talkWhy && event.in.who !== 'chief' ? `: ${event.talkWhy}` : ''}`),
})

function draw(event, isNew = false) {
  const live = !!event.now, open = opened === event.id
  const element = h(`article.event.${event.quiet && !live ? 'quiet' : 'loud'}${live ? '.live' : event.quiet ? '' : `.${kindOf(event)}`}${isNew ? '.new' : ''}${event.talk ? '.in-talk' : ''}`, { 'data-id': event.id, 'data-talk': event.talk },
    talkLine(event).over,
    h('.row', { onclick: () => { if (!getSelection()?.toString()) toggle(event.id) } },
      h('button.time', { 'aria-expanded': open, 'aria-label': `${clock(event.at)}, ${open ? 'close' : 'open'}`, onclick: (press) => { press.stopPropagation(); toggle(event.id) } }, clock(event.at)),
      came(event), thought(event), did(event)),
    talkLine(event).under)
  for (const one of element.querySelectorAll('[data-since]')) tick(one)
  return element
}

const tick = (span) => { span.textContent = `${Math.max(0, (Date.now() - Date.parse(span.dataset.since)) / 1000).toFixed(0)} s` }
setInterval(() => {
  for (const one of document.querySelectorAll('[data-since]')) tick(one)
  for (const one of document.querySelectorAll('[data-age]')) if (one.textContent !== age(one.dataset.age)) one.textContent = age(one.dataset.age)
}, 1_000)

// --- The stream ---

/** When an event stands on the page: its own time, and for all of a talk that of its newest, so that its rows are together. */
const standsAt = (event) => talks.get(event.talk)?.at ?? event.at
/** What runs now stands above the rest, with all of its talk. */
const isUp = (event) => talks.get(event.talk)?.isUp ?? !!event.now
/** Of each talk the time of its newest and whether something of it runs now: counted once for all that is placed. */
let talks = new Map()
function countTalks() {
  talks = new Map()
  for (const { event } of events.values()) if (event.talk) {
    const had = talks.get(event.talk)
    talks.set(event.talk, { at: had && had.at > event.at ? had.at : event.at, isUp: !!had?.isUp || !!event.now })
  }
}
/** They write a note in it: a field that is moved or drawn anew loses the cursor, and what is typed then is lost. */
const isWrittenIn = (element) => document.activeElement?.tagName === 'INPUT' && element.contains(document.activeElement)
/** And a button that is moved or drawn anew under the mouse loses its click. */
let pressed
const isHeld = (element) => isWrittenIn(element) || element.contains(pressed)
/** Its place among the others, with the rest of its talk. */
function stand(event) {
  countTalks()
  const stream = $('stream'), at = standsAt(event), up = isUp(event), before = (one, other) => { if (other) other.before(one); else stream.insertBefore(one, stream.querySelector('.older')) }
  const its = event.talk ? [...events.values()].filter((one) => one.event.talk === event.talk).sort((a, b) => b.event.at.localeCompare(a.event.at)) : [events.get(event.id)]
  if (its.some((one) => isHeld(one.element))) {
    // The talk goes to its place once they have left it: until then only a new row of it is put, beside the others.
    unread.add(event.id)
    const own = events.get(event.id), i = its.indexOf(own)
    if (!own.element.isConnected) { if (its[i + 1]) its[i + 1].element.before(own.element); else its[i - 1].element.after(own.element) }
    return
  }
  const mine = new Set(its.map((one) => one.element))
  const isBelow = (other) => (up === isUp(other) ? standsAt(other) <= at : up)
  const below = [...stream.children].find((one) => one.dataset.id && !mine.has(one) && isBelow(events.get(one.dataset.id).event))
  for (const { element } of its) before(element, below)
}

/** News came of these while the person wrote a note in them, or pressed something there. */
const unread = new Set()
addEventListener('pointerdown', ({ target, button }) => { if (button === 0) pressed = target }, true)
for (const over of ['pointerup', 'pointercancel']) addEventListener(over, () => { setTimeout(() => { pressed = undefined; drawUnread() }) }, true)
function drawUnread() {
  const all = [...unread].flatMap((id) => events.get(id)?.event ?? [])
  unread.clear()
  if (all.length) put(all, true, true)
}
/** Puts events where their time has them, keeping what the person reads where it is. [again]: they were waited with, and stand anew. */
function put(told, isNews, again = false) {
  const stream = $('stream'), down = stream.scrollTop > 60, held = [...stream.querySelectorAll('.event')].find(isHeld)
  // What stands at the top of what they see, and where: a row that moves with its talk is no hold.
  const moved = new Set(told.map((event) => event.talk).filter(Boolean)), top = stream.getBoundingClientRect().top
  const hold = !isNews ? undefined : held ?? (!down ? undefined : [...stream.querySelectorAll('.event')].find((one) => one.getBoundingClientRect().bottom > top && !moved.has(one.dataset.talk))), was = hold?.getBoundingClientRect().top
  let added = 0
  for (const event of told) {
    const had = events.get(event.id)
    if (!event.now) writing.delete(event.id)
    if (had && isHeld(had.element)) { had.event = event; unread.add(event.id); continue }
    if (!passes(event)) { if (had) { had.element.remove(); events.delete(event.id) } continue }
    const element = draw(event, isNews && !had)
    if (had) {
      keepKeys(had.element, () => {
        const whole = had.element.querySelector('.whole')
        if (whole) element.querySelector('.row').after(whole)
        had.element.replaceWith(element)
        return element
      })
    }
    events.set(event.id, { event, element })
    if (again || !had || had.event.talk !== event.talk || !had.event.now !== !event.now) { stand(event); added += had ? 0 : 1 }
    if (opened === event.id && (isNews || !had)) void fill(event.id)
  }
  days()
  if (hold?.isConnected) stream.scrollTop += hold.getBoundingClientRect().top - was
  if ((down || held) && isNews && added) {
    unseen += added
    $('fresh').hidden = false
    $('fresh').textContent = `${number(unseen)} new`
  }
}

/** The keys stay on the button they were on, through a [change] that makes what they are in anew. */
function keepKeys(element, change) {
  const at = document.activeElement, its = at?.tagName === 'BUTTON' && element.contains(at) ? at : undefined, made = change()
  if (its) (made.contains(its) ? its : [...made.querySelectorAll('button')].find((one) => one.className === its.className && one.textContent === its.textContent))?.focus({ preventScroll: true })
}

/** A line between two days, above the older one. */
function days() {
  countTalks()
  for (const one of $('stream').querySelectorAll('.day')) one.remove()
  let day = new Date().toDateString()
  for (const one of $('stream').querySelectorAll('.event')) {
    const { event } = events.get(one.dataset.id), at = standsAt(event)
    if (!isUp(event) && dayOf(at) !== day) { day = dayOf(at); one.before(h('.day', dayName(at))) }
  }
}

/** What comes while another view is being asked for: it is put there once that stands. */
let meanwhile
/** What waits until the note they write is kept: the `stream` loaded anew, or the `page` itself. */
let late
const isWriting = () => { const at = document.activeElement; return at?.tagName === 'INPUT' && !!at.closest('.event') && at.value !== at.defaultValue }
function goLate() {
  // A page that is loaded anew knows of no mark that did not arrive.
  if (!late || isWriting() || (late === 'page' && unsaved.size)) return
  const what = late
  late = undefined
  if (what === 'page') location.reload(); else void load()
}
async function load(older = false) {
  if (!older && isWriting()) { late ??= 'stream'; return }
  if (isMarks) { if (!older) void marks(); return }
  if (older && meanwhile) return
  const turn = ++asking, stream = $('stream')
  if (!older) meanwhile = []
  const last = older ? [...stream.querySelectorAll('.event')].at(-1)?.dataset.id : undefined
  try {
    const { only, agent, words } = filter
    const answer = await ask({ get: 'events', limit: 150, ...(only ? { only } : {}), ...(agent ? { agent } : {}), ...(words ? { words } : {}), ...(last ? { before: last } : {}) })
    const top = older ? null : await about()
    if (turn !== asking) return
    if (!older) { events.clear(); unseen = 0; $('fresh').hidden = true; stream.replaceChildren(...[top].filter(Boolean)) }
    stream.querySelector('.older')?.remove()
    put(answer.events, false)
    more = answer.more
    if (more) stream.append(h('button.older.button', { onclick: () => void load(true) }, 'Older'))
    if (!events.size) stream.append(h('.empty', h('h2', filter.words || filter.agent || filter.only ? 'Nothing here' : 'Nothing has come in yet'), h('p', filter.words || filter.agent || filter.only ? h('button.link', { onclick: () => choose({ only: '', agent: '', words: '' }) }, 'Show everything') : 'As an agent stops or you speak, it comes in here.')))
  } catch (error) { if (turn === asking) { events.clear(); stream.replaceChildren(h('.empty', h('h2', error.message))) } }
  if (!older && turn === asking) for (const [step, { error }] of unsaved) if (error) void keep(step)
  // Of two asked for one after the other the last one stands, and puts it.
  if (turn === asking && meanwhile) { const came = meanwhile; meanwhile = undefined; if (came.length) told(came) }
}

/** Only one agent: why it stands where it does, now. */
async function about() {
  if (!filter.agent) return null
  const answer = await ask({ get: 'why', agent: filter.agent }).catch(() => ({}))
  return h('.about', h('b', nameOf(filter.agent)), answer.text && [': ', answer.text, answer.because && ` ${answer.because}`], ' ', h('button.link', { onclick: () => choose({ agent: '' }) }, 'Show every agent'))
}

/** The page goes elsewhere: nothing is open, and a search that has not begun does not begin. */
function leave() {
  clearTimeout(typing)
  opened = ''
  history.replaceState(null, '', location.pathname)
}
function choose(change) {
  leave()
  isMarks = false
  Object.assign(filter, change)
  $('words').value = filter.words
  drawWhich()
  $('stream').scrollTop = 0
  void load()
}

const drawWhich = () => $('which').replaceChildren(...[['', 'Everything'], ['you', 'What reached you']].map(([only, name]) => h('button', { 'aria-pressed': filter.only === only, onclick: () => choose({ only }) }, name)))

// --- What it does this moment ---

/** Only while it is so. */
function modelLine({ is, since, what, now: takes, usual }) {
  const s = (ms) => ms < 9_950 ? Math.round(ms / 100) / 10 : Math.round(ms / 1_000)
  return is === 'silent' ? `The model does not answer. Since ${clock(since).slice(0, 5)}.` : `The model is slow: ${what === 'first' ? 'first words' : 'an answer'} after ${s(takes)} s, usually ${s(usual)}.`
}

/** Back to the whole stream, from the marks or from a part of it. */
async function everything() {
  if (!isMarks && !filter.only && !filter.agent && !filter.words) return
  leave()
  isMarks = false
  Object.assign(filter, { only: '', agent: '', words: '' })
  $('words').value = ''
  drawWhich()
  await load()
}
/** From the top to the rows of a talk, whatever the page shows. */
async function toTalk(id) {
  await everything()
  $('stream').querySelector(`[data-talk="${CSS.escape(id)}"]`)?.scrollIntoView()
}
/** To one event, opened. One older than what is loaded stands alone. */
async function toEvent(id) {
  await everything()
  if (!events.has(id)) {
    const { event } = await ask({ get: 'event', id }).catch(() => ({}))
    if (!event) return
    asking += 1
    more = false
    events.clear()
    $('stream').replaceChildren(h('.about', 'One earlier event. ', h('button.link', { onclick: () => choose({}) }, 'Show everything')))
    put([event], false)
  }
  if (opened !== id) toggle(id)
  events.get(id)?.element.scrollIntoView()
}

function drawNow() {
  const top = $('now'), strip = $('waits')
  strip.hidden = true
  if (!now) { top.replaceChildren(h('.light.off'), h('div', h('h1', link === 'over' ? 'The dashboard has ended' : 'Opening Chief'))); return }
  const waits = now.waiting.filter((one) => !isPutOff(one)), doing = (kind) => now.doing.filter((step) => step.kind === kind)
  const here = now.computers.filter((one) => one.reachable).length
  const looks = doing('look')
  const [light, title, line] = link === 'over' ? ['fault', 'The dashboard has ended', 'Run harness chief watch again and this page goes on by itself.']
    : now.chief === 'away' ? ['fault', `${now.on} does not answer`, 'Chief runs there. It is asked again until it does.']
      : now.chief === 'off' ? ['off', `Chief is not running${now.on ? ` on ${now.on}` : ''}`, 'It starts with a Harness Pro on the cable.']
        : now.chief === 'no-model' ? ['fault', 'Chief has no model', 'It waits for its key or the Harness server, and looks again every minute.']
          : now.chief === 'starting' ? ['off', 'Chief is reading your agents', '']
            : [looks.length || doing('think').length || doing('check').length || doing('talk').length ? 'thinks' : 'well', doing('heard').length ? 'Listening to you' : doing('said').length ? 'Speaking to you' : doing('talk').length ? 'Thinking of an answer for you'
              : looks.length ? `Reading ${and(looks.map((step) => nameOf(step.agent)))}` : doing('think').some((step) => step.title.startsWith('Ideas')) ? 'Thinking up something new' : doing('think').length || doing('check').length ? 'Thinking about what is new' : `Following ${count(now.agents.length, 'agent')} on ${count(here, 'computer')}`]
  if (waits.length && now.chief === 'ready' && link !== 'over') {
    strip.hidden = false
    strip.replaceChildren(h('b', `${count(waits.length, 'decision waits', 'decisions wait')} for you`), ...waits.map((one) => h('span', one.question, ' ', h('small', one.agent && `${one.agent}, `, h('span', { 'data-age': one.t }, age(one.t))))))
  }
  document.title = waits.length && now.chief === 'ready' ? `(${waits.length}) Chief` : 'Chief'
  top.replaceChildren(h(`.light.${light}`), h('div', h('h1', title),
    line && h('p', line),
    now.talk && now.chief === 'ready' && link !== 'over' && h('p.talked', h('button.link', { onclick: () => void toTalk(now.talk.id) }, `You talked with Chief at ${clock(now.talk.at).slice(0, 5)}: ${count(now.talk.turns, 'turn')}${now.talk.sent ? `, ${number(now.talk.sent)} sent` : ''}.`)),
    now.model && now.chief === 'ready' && link !== 'over' && h('p.model', { role: 'status' }, modelLine(now.model)),
    now.back && now.chief === 'ready' && link !== 'over' && h('p.back', `Looking back: ${count(now.back.looked, 'answer')} read`)))
}

// --- Live ---

let wordsLater
let build = ''
async function listen() {
  if (!await isOurs()) { if (link !== 'over') { link = 'over'; drawNow() } setTimeout(listen, 1_500); return }
  link = 'opening'
  const source = new EventSource('events')
  source.onopen = () => { link = 'live'; drawNow(); void load() }
  source.onmessage = ({ data }) => {
    const news = JSON.parse(data)
    // The command runs again from a newer Harness: so does this page, where the person is.
    if (news.build) { if (build && news.build !== build) { late = 'page'; goLate() } build = news.build; return }
    if (news.now) { now = news.now; drawNow() }
    if (news.again) void load(); else if (news.events) told(news.events)
    for (const { event, run, text } of news.words ?? []) {
      if (run > 0 && writing.has(event)) continue
      writing.set(event, text)
      const place = events.get(event)
      if (place?.event.now) { const line = place.element.querySelector('.writes > div'); if (line) line.textContent = text }
    }
  }
  // It ended, or this computer slept: at the same address when it runs again.
  source.onerror = () => {
    if (link !== 'over') { link = 'over'; drawNow() }
    source.close()
    setTimeout(listen, 1_500)
  }
}

function told(news) {
  if (isMarks) return
  if (meanwhile) { meanwhile.push(...news); return }
  if (!filter.words) { $('stream').querySelector('.empty')?.remove(); put(news, true); return }
  // Only the server reads whole steps.
  put(news.filter((event) => events.has(event.id)), true)
  clearTimeout(wordsLater)
  wordsLater = setTimeout(async () => { const { events: found } = await ask({ get: 'events', limit: 50, ...Object.fromEntries(Object.entries(filter).filter(([, value]) => value)) }); put(found.filter((event) => !events.has(event.id)), true) }, 800)
}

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
  return out
}
const cells = (line) => line.trim().replace(/^\||\|$/g, '').split('|').map((one) => one.trim())
const table = ([top, , ...rest]) => h('.scroll', h('table', h('thead', h('tr', cells(top).map((one) => h('th', inline(one))))), h('tbody', rest.map((line) => h('tr', cells(line).map((one) => h('td', inline(one))))))))
/** An agent's Markdown, as far as it helps reading: headings, lists, code and tables; every other line as it is. */
function prose(text, depth = 0) {
  const box = h('.text'), lines = text.replace(/\r/g, '').split('\n')
  let plain = []
  const flush = () => { let part = []; for (const one of [...plain, '']) if (one.trim()) part.push(one); else if (part.length) { box.append(h('p', inline(part.join('\n')))); part = [] } plain = [] }
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    if (/^\s*(```|~~~)/.test(line)) {
      flush()
      const fence = line.trim().slice(0, 3), code = []
      for (i += 1; i < lines.length && !lines[i].trim().startsWith(fence); i += 1) code.push(lines[i])
      box.append(h('pre', code.join('\n')))
    } else if (/^#{1,6} /.test(line)) { flush(); box.append(h('h4', inline(line.replace(/^#+ /, '')))) } else if (/^=== /.test(line)) { flush(); box.append(h('h4', line.slice(4))) } else if (/^#\d+ · /.test(line)) { flush(); box.append(h('p.said', inline(line.replace(/^#\d+ · /, '')))) } else if (depth < 3 && /^\s*\|/.test(line)) {
      flush()
      const block = [line]
      while (/^\s*\|/.test(lines[i + 1] ?? '')) block.push(lines[i += 1])
      // A table of the agent's, or its words as Chief marks them for the model: a bar before every line.
      box.append(/^\s*\|[\s:|-]+\|\s*$/.test(block[1] ?? '') && !block[1].startsWith('| |') ? table(block) : h('blockquote', prose(block.map((one) => one.replace(/^\s*\| ?/, '')).join('\n'), depth + 1)))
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
/** What a model gave for words, as words. */
const asWords = (value) => (typeof value === 'string' ? value : value === undefined || value === null ? '' : JSON.stringify(value))
function parsed(text) {
  const from = text.indexOf('{'), to = text.lastIndexOf('}')
  if (from < 0 || to < from || text.slice(0, from).replace(/```(json)?/g, '').trim() || text.slice(to + 1).replace(/```/g, '').trim()) return null
  try { const value = JSON.parse(text.slice(from, to + 1)); return value && typeof value === 'object' && !Array.isArray(value) ? value : null } catch { return null }
}

/** What the person opened stays open when the event is drawn again. */
const openTexts = new Set()
/** A whole text: short of itself until asked for, and as it was written when asked for that. */
function whole(text, key, { raw = false, short = 900 } = {}) {
  const box = h('div')
  const redraw = () => {
    const all = openTexts.has(key), asIs = openTexts.has(`${key} raw`), long = text.length > short || text.split('\n').length > 14
    const flip = (name) => () => { if (openTexts.has(name)) openTexts.delete(name); else openTexts.add(name); redraw() }
    box.replaceChildren(h(long && !all ? '.clamp' : 'div', asIs ? h('.raw', text) : prose(text)),
      ...(long || raw ? [h('.more', long && h('button.link', { onclick: flip(key) }, all ? 'Less' : 'All of it'), raw && h('button.link', { onclick: flip(`${key} raw`) }, asIs ? 'Readable' : 'As written'))] : []))
  }
  redraw()
  return box
}

// --- An opened event ---

function toggle(id) {
  // What they were writing there is kept first.
  if ([opened, id].some((one) => events.get(one) && isWrittenIn(events.get(one).element))) document.activeElement.blur()
  const had = opened
  opened = had === id ? '' : id
  for (const one of new Set([had, id])) { const place = events.get(one); if (place) { keepKeys(place.element, () => { const fresh = draw(place.event); place.element.replaceWith(fresh); return place.element = fresh }) } }
  if (opened) fill(id)
  history.replaceState(null, '', opened ? `#${opened}` : location.pathname)
}

const part = (title, ...inside) => h('section.part', h('h3', title), inside)
const ASKED = { look: 'Does this need you? Asked three times.', check: 'Is it answered already?', think: 'What it means with everything else', talk: 'What to answer you' }
const HOW = { said: 'You told Chief', typed: 'You answered the agent yourself', later: 'Put off', moved_on: 'The agent went on without you' }
const SAY = /<\s*say\s*>([^]*?)(?:<\s*\/\s*say\s*>|$)/gi
const spoken = (out) => [...out.matchAll(SAY)].map(([, words]) => words.trim()).join(' ').replace(/\[([a-z][a-z -]{1,24})\]\s*/gi, '')

async function fill(id) {
  const place = events.get(id)
  const answer = await ask({ get: 'event', id }).catch((error) => ({ error: error.message }))
  if (opened !== id || !place) return
  const { element } = events.get(id)
  if (isHeld(element)) return void unread.add(id)
  const steps = answer.steps ?? []
  keepKeys(element, () => { element.querySelector('.whole')?.remove(); element.querySelector('.row').after(h('.whole', h('div'), answer.error ? h('div', h('p.soft', answer.error)) : [h('div', wentIn(steps)), h('div', wasThought(steps)), h('div', wasDone(answer.event, steps, answer.decision))])); return element })
}

/** Each message of an agent's turn: what the person and it wrote, and the tools it used in one line that opens. */
function turns(text, key) {
  const all = text.split(/^(?=#\d+ [\w ]+: )/m).filter((one) => one.trim()).map((one) => /^#\d+ ([\w ]+): ([^]*)$/.exec(one) ?? [one, '', one])
  if (!all.some(([, who]) => who)) return whole(text, key)
  const tools = all.filter(([, who]) => who === 'tool')
  return h('div', all.filter(([, who]) => who !== 'tool').map(([, who, words], i) => h('.said-by', who === 'person' && h('b', 'You: '), whole(words.trim(), `${key} ${i}`))),
    tools.length > 0 && fold(`${key} tools`, `Used ${count(tools.length, 'tool')}`, tools.map(([, , words]) => h('p.raw', words.trim()))))
}

/** Its own words first, then all the model was given with them. */
function wentIn(steps) {
  const [first] = steps, asked = steps.filter((step) => step.runs && step.in)
  return [
    first && !first.runs && first.in && part(first.kind === 'message' ? 'All it wrote' : 'All that was heard', h('.box', first.kind === 'message' ? turns(first.in, `${first.id} in`) : whole(first.in, `${first.id} in`))),
    asked.map((step) => fold(`${step.id} given`, `All Chief was given${asked.length > 1 ? ` to ask: ${ASKED[step.kind] ?? step.kind}` : ''}`, h('.box', whole(step.in, `${step.id} all`, { raw: true })))),
  ]
}

const TOOLS = { read_agent: 'Read an agent', search: 'Searched', write_page: 'Wrote its notes', open_decision: 'Opened a decision', close_decision: 'Closed a decision', set_outcome: 'Wrote down what came of it', decide: 'Sent your decision', tell: 'Told an agent', later: 'Put it off', remember: 'Kept a rule' }
/** Closed until it is opened, and open again when the event is drawn again. */
const fold = (key, title, ...inside) => h('details', { open: openTexts.has(key), ontoggle: (event) => { if (event.target.open) openTexts.add(key); else openTexts.delete(key) } }, h('summary', title), inside)

function wasThought(steps) {
  return steps.filter((step) => step.runs).map((step) => part(ASKED[step.kind] ?? 'What it thought', step.runs.map((run, i) => {
    const said = parsed(run.out ?? ''), bring = typeof said?.bring === 'boolean' ? said.bring : undefined, key = `${step.id} ${i}`
    const words = said ? asWords(said.why) : spoken(run.out ?? '') || (run.out ?? '')
    const verdict = run.failed !== undefined ? h('span.no', `No answer: ${run.failed}`) : bring === undefined ? 'It came to this' : bring ? h('span.yes', 'Yes, bring it') : h('span.no', 'No')
    return h('.box', h('header', verdict, h('span.soft', took(run.ms))), words && whole(words, `${key} came to`),
      run.thought && fold(`${key} thought`, 'Every word it thought', whole(run.thought, `${key} words`)),
      (run.tools ?? []).map((tool, n) => fold(`${key} tool ${n}`, `${TOOLS[tool.name] ?? tool.name}, ${took(tool.ms)}`, whole(tool.in, `${key} tool ${n} in`, { short: 500 }), whole(tool.out, `${key} tool ${n} out`, { short: 500 }))))
  })))
}

function wasDone(event, steps, decision) {
  const last = steps.find((step) => step.id === event.judged) ?? steps[0]
  return [
    decision && part('The decision', h('.box', h('p', h('b', `“${asWords(decision.spoken).replace(/^\s*\[[a-z -]+\]\s*/i, '')}”`)),
      h('ol.choice', decision.options.map((one, i) => h(decision.call === i ? 'li.is' : 'li', one, decision.pick === i && h('span.pick', '  Chief would pick this'), decision.call === i && '  Your choice'))),
      decision.why && h('p.soft', `Why that one: ${decision.why}`), decision.facts?.length > 0 && fold(`${decision.id} facts`, 'What it knew', h('ul', decision.facts.map((one) => h('li', one)))),
      h('p', h('b', decision.how ? HOW[decision.how] ?? decision.how : 'Waits for you'), decision.words && `: “${decision.words}”`, decision.outcome && ` What came of it: ${decision.outcome}`))),
    steps.filter((step) => ['said', 'sent', 'page', 'rule'].includes(step.kind) && step.in).map((step) => part({ said: 'All it said', sent: `All it sent${step.agent ? ` to ${nameOf(step.agent)}` : ''}`, page: `Its notes on ${step.title.slice(step.title.indexOf(':') + 1).trim() || 'this'}`, rule: 'Your rule' }[step.kind], h('.box', whole(step.in, `${step.id} out`)))),
    last?.took && part(`${(last.took.ms / 1000).toFixed(1)} s from your last word to its first`, h('.box.fields', last.took.parts.map((one) => [h('dt', one.what), h('dd', took(one.ms))]))),
    steps.some((step) => step.code?.length) && fold(`${event.id} rules`, 'Rules that decided it', h('.box', h('ul', steps.flatMap((step) => step.code ?? []).map((line) => h('li', inline(line)))))),
    // One that stands out has it on its row.
    last && event.quiet && part('Was this right?', judge(last, event.id)),
  ]
}

const CAUSES = { misheard: 'It misheard', 'not-told': 'It was not told', thought: 'It thought wrong', code: 'A rule held it', late: 'Too late' }
let marksGoing = Promise.resolve()
/** Marks that are on their way, by step, and those that did not arrive: they are sent again when all is loaded anew. */
const unsaved = new Map()
/** One after another: a note that follows is about the mark before it. The mark as it is kept, or nothing. */
async function keep(step) {
  const it = unsaved.get(step)
  it.error = ''
  const answer = await (marksGoing = marksGoing.then(() => ask({ mark: { step, right: it.mark.right, note: it.mark.note, ...(it.cause ? { cause: it.cause } : {}) } })).catch((error) => ({ error: error.message })))
  const mark = answer.error ? undefined : (await ask({ get: 'step', id: step }).catch(() => ({}))).mark ?? it.mark
  if (unsaved.get(step) !== it) return
  if (mark) unsaved.delete(step); else it.error = `Not kept: ${answer.error}`
  // Drawn anew since it was pressed, it says so too.
  for (const { event } of events.values()) if (event.judged === step) { if (mark) event.mark = mark; put([event], true) }
  goLate()
  return mark
}
/** [event]: whose row has it. */
function judge(step, event) {
  const going = unsaved.get(step.id)
  if (going) step.mark = going.mark
  const note = h('input', { type: 'text', placeholder: 'Why?', 'aria-label': 'Why', value: step.mark?.note ?? '', maxLength: 2000, hidden: !step.mark })
  note.defaultValue = note.value
  const causes = h('.causes', { role: 'group', 'aria-label': 'What went wrong' })
  const show = () => {
    const { mark } = step, is = mark?.cause?.what
    yes.setAttribute('aria-pressed', mark?.right === true); no.setAttribute('aria-pressed', mark?.right === false)
    // The same buttons for as long as they are there: one that is put in the place of another under the mouse loses its click.
    if ((mark?.right === false) !== causes.childElementCount > 0) causes.replaceChildren(...(mark?.right === false ? Object.entries(CAUSES).map(([what, name]) => h('button.button', { value: what, onclick: () => say(false, what) }, name)) : []))
    for (const one of causes.children) one.setAttribute('aria-pressed', one.value === is)
  }
  const say = async (right, cause) => {
    if (note.hidden) { note.hidden = false; note.focus() }
    // One that did not arrive said what went wrong: that goes with the next.
    const what = right ? undefined : cause ?? unsaved.get(step.id)?.cause, had = right || step.mark?.right ? undefined : step.mark?.cause
    step.mark = { right, note: note.value, ...(what ? { cause: { what } } : had ? { cause: had } : {}) }
    note.defaultValue = note.value
    unsaved.set(step.id, { mark: step.mark, cause: what })
    kept.textContent = ''
    show()
    // What is drawn before the news of it comes has it too.
    const place = events.get(event)
    if (place) place.event = { ...place.event, mark: step.mark }
    const mark = await keep(step.id)
    if (mark) { step.mark = mark; show() }
    if (mark || unsaved.get(step.id)?.error) kept.textContent = mark ? 'Kept' : unsaved.get(step.id).error
  }
  const yes = h('button.button.right', { onclick: () => say(true) }, 'Right'), no = h('button.button.wrong', { onclick: () => say(false) }, 'Wrong')
  const kept = h('span.soft', { role: 'status' }, going ? going.error : step.mark && 'Kept')
  note.addEventListener('change', () => say(step.mark?.right ?? true))
  note.addEventListener('keydown', (event) => { if (event.key === 'Enter') note.blur() })
  // After it is kept: what is drawn then has it.
  note.addEventListener('blur', () => {
    // Another window took the keys: what they wrote is kept as well.
    if (note.value !== note.defaultValue) void say(step.mark?.right ?? true)
    void marksGoing.then(() => { drawUnread(); goLate() })
  })
  show()
  return [h('.judge', yes, no, note, kept), causes]
}

// --- How well it knows them ---

/** What a call is about, as a person would say it. */
const KINDS = { ship: 'merge or wait', design: 'how it looks', scope: 'what is in it', order: 'what comes first', access: 'who gets in', spend: 'what to pay for', delete: 'what to delete', fix: 'how to mend it', other: 'other things' }

/** Where it would have chosen otherwise. A click opens what brought it to them, while that is kept. */
function otherwise({ at, question, pick, call, event }) {
  const day = new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }), open = (press) => { press.stopPropagation(); void toEvent(event) }
  return h('article.event.loud', h(`.row${event ? '' : '.still'}`, event ? { onclick: open } : {}, event ? h('button.time', { 'aria-label': `Open: ${question}`, onclick: open }, day) : h('span.time', day),
    h('.cell', h('p', question)), h('.cell', h('p', h('span.soft', 'Chief: '), pick)), h('.cell', h('p', h('span.soft', 'You: '), h('b', call)))))
}

/** How often Chief's own pick was their call, as it was counted (known.ts). Nothing while there is no call. */
function knows({ calls, same, last, kinds, other, own, before }) {
  if (!calls) return []
  if (calls < 10) return [h('.about', `Too few calls yet to say how well Chief knows you: ${calls}.`)]
  const of = (one) => `${number(one.same)} of ${number(one.calls)}`, silent = before.all - before.calls
  return [
    h('.about.knows',
      h('p', h('b', `Chief would have chosen as you did in ${of({ calls, same })} calls`), `, and in ${last.same} of the last ${last.calls}.`),
      h('p.kinds', kinds.map((one) => h('span', `${KINDS[one.kind]}: `, h('b', of(one))))),
      own > 0 && h('p.soft', `${number(own)} more you answered in words of your own: ${own === 1 ? 'that counts' : 'those count'} as neither.`),
      before.calls > 0 && h('p.soft', `Of the calls from before it was there it picked ${of(before)} as you had, afterwards.`),
      silent > 0 && h('p.soft', `It also goes by ${count(silent, 'call')} you made before it was there.`)),
    ...(other.length ? [h('.day', 'Where it would have chosen otherwise'), ...other.map(otherwise)] : []),
  ]
}

// --- What was marked ---

async function marks() {
  // From the click on: nothing else that is loaded takes its place.
  const turn = ++asking
  leave()
  isMarks = true
  more = false
  meanwhile = undefined
  // A click here ends a note they write: it is kept first, or the marks came without it.
  await marksGoing
  // A Chief on another computer may be too old to count.
  const [all, known] = await Promise.all([ask({ get: 'marks' }).catch(() => null), ask({ get: 'known' }).catch(() => ({}))])
  // They went elsewhere meanwhile.
  if (turn !== asking) return
  if (!all) { isMarks = false; void load(); return }
  events.clear()
  unseen = 0
  $('fresh').hidden = true
  $('stream').replaceChildren(...knows(known), h('.about', all.length ? `You marked ${count(all.length, 'step')}. ` : 'Nothing is marked yet. Say of an event whether it was right. ', h('button.link', { onclick: () => choose({}) }, 'Back')),
    ...all.map((one) => h('article.event.loud', h('.row', h('span.time', one.brief ? clock(one.brief.at) : ''), h('.cell', h('p', one.brief?.title ?? 'It is no longer kept')), h('.cell', h('p', one.note || '')), h('.cell', h('span', h(`span.tag.${one.right ? 'closed' : 'failed'}`, one.right ? 'Right' : one.cause ? CAUSES[one.cause.what] : 'Wrong')))))))
}

$('marks').addEventListener('click', () => void marks())
$('fresh').addEventListener('click', () => { $('stream').scrollTop = 0; unseen = 0; $('fresh').hidden = true })
$('stream').addEventListener('scroll', () => {
  const stream = $('stream')
  if (stream.scrollTop < 60 && unseen) { unseen = 0; $('fresh').hidden = true }
  if (more && stream.scrollTop + stream.clientHeight > stream.scrollHeight - 600) { more = false; void load(true) }
}, { passive: true })
$('words').addEventListener('input', () => { clearTimeout(typing); typing = setTimeout(() => { isMarks = false; leave(); filter.words = $('words').value.trim(); void load() }, 250) })
document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && opened) toggle(opened) })
// Loaded again with an event open, as after an update: it is open again.
opened = decodeURIComponent(location.hash.slice(1))
// The headings stand over their columns, also beside a bar that takes room.
new ResizeObserver(() => $('heads').style.setProperty('--bar', `${$('stream').offsetWidth - $('stream').clientWidth}px`)).observe($('stream'))
drawWhich()
drawNow()
void listen()
