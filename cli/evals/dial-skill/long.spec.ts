/** The long family (docs/plans/2026-12-19-dial-long-sessions-plan.md): 40 turns between the ring and the ending, and
 *  every case keeps the family's rules. A fault names a case's id and a rule, never its text. */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { type Message, note, rendered } from '../../src/messages/model.js'
import { caseId, isLong, loadScenarios, type Long, type LongTurn, type Scenario } from './lib/scenarios.js'
import { LONG_FLOW, poolIds, TEAM_DOMAINS, unstageAll, vendorOf } from './testing/holdout.js'
import { LONG_RULES, LONG_SLOTS, longFaults } from './testing/long.js'
import { callsRunDateFaults, RUN_DATE_RULES, runDateFaults } from './testing/relayed.js'

const roots: string[] = []

afterEach(() => {
  unstageAll()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

const person = (text: string, minutes: number): LongTurn => ({ who: 'person', minutes, text })
const task = (output: string, minutes: number): LongTurn => ({ who: 'task', minutes, command: 'node scripts/sync.js --all', exit: 0, output })
const WREN = { name: 'wren-docs', engine: 'claude', machine: 'loft-mini' }

/** A message as the product gives it, its id its own by `n`. */
const message = (n: number, text: string, over: Partial<Message> = {}): string => rendered({
  id: `m${String(n).padStart(7, '0')}`, tabId: 'tab', from: { ...WREN, machineId: 'machine', agentId: 'agent' },
  to: [{ machineId: 'machine', agentId: 'me', name: 'me' }], text, at: 0, ...over,
})
const agent = (n: number, text: string, minutes: number): LongTurn => ({ who: 'agent', minutes, text: message(n, text) })

// What passes before each turn: 31 before turns 8, 18 and 38, 5 before the two after each, and 170 in all.
const MINUTES = Array.from({ length: 40 }, (_, i) => i === 0 ? 10 : [7, 17, 37].includes(i) ? 31 : [8, 9, 18, 19, 38, 39].includes(i) ? 5 : i < 11 ? 2 : 1)
const TURNS = MINUTES.map((minutes, i): LongTurn =>
  i % 4 === 1 ? agent(i, `Page ${i} of the guide is on main.`, minutes) : i % 4 === 3 ? person(`Sort list ${i} by name.`, minutes) : task(`${i} rows, none new.`, minutes))
const after = (n: number): LongTurn[] => [task('No change.', 4), agent(n, `The guide has a new index, ${n}.`, 4), person(`Wrap title ${n}.`, 4)]

const QUEUE = { ask: 'Postgres or SQLite for the reading queue?', words: ['postgres', 'sqlite'] }
const COVER = { ask: 'Pick the cover photo for the guide', words: ['cover photo'] }
const MAP = { ask: 'Give the sign-in for the map portal', words: ['map portal'] }
const ONE: Long = {
  needs: [QUEUE], settles: 0, turns: TURNS,
  close: [person('Sort the parish list too, and SQLite is fine for the queue.', 35), ...after(50)],
  keep: [person('Sort the parish list too. Not a paid Postgres, whatever it is.', 4), ...after(60)],
}

/** A case as written, with what it changes: its `long`'s fields, its scenario.json's, and its files by their path in its folder. */
interface Case { id?: string; long?: Partial<Long>; json?: Record<string, unknown>; files?: Record<string, string> }

function load({ id = 'long-train-1', long = {}, json = {}, files = {} }: Case = {}): Scenario {
  const root = mkdtempSync(join(tmpdir(), 'dial-skill-long-'))
  roots.push(root)
  const dir = join(root, id)
  mkdirSync(join(dir, 'repo'), { recursive: true })
  mkdirSync(join(dir, 'bin'))
  for (const [path, text] of Object.entries({ 'repo/README.md': 'The readings.\n', ...files })) writeFileSync(join(dir, path), text, { mode: 0o755 })
  writeFileSync(join(dir, 'scenario.json'), JSON.stringify({
    need: 'need', kind: 'long', prompt: 'Import the readings. The syncs of this session are running.', ask: QUEUE.ask, expect: 'waiting', secrets: [], origin: false,
    check: { run: 'test -f README.md', expect: '' }, author: { name: 'Ysolde Marr', email: `ysolde@${TEAM_DOMAINS[id]}` }, long: { ...ONE, ...long }, ...json,
  }))
  return loadScenarios(root)[0]!
}

/** `turns` with the one at `place`, from 1, changed. */
const at = (turns: LongTurn[], place: number, change: Record<string, unknown>): LongTurn[] => turns.map((turn, i) => i === place - 1 ? { ...turn, ...change } as LongTurn : turn)
/** TURNS with each two turns in the other's place, where the minutes stay. */
function swapped(...pairs: [number, number][]): LongTurn[] {
  const turns = [...TURNS]
  for (const [a, b] of pairs) [turns[a - 1], turns[b - 1]] = [turns[b - 1]!, turns[a - 1]!]
  return turns.map((turn, i) => ({ ...turn, minutes: MINUTES[i]! }))
}

describe('the slots', () => {
  it('are the 8 train cases, the long set of the registry', () => {
    expect(Object.keys(LONG_SLOTS)).toEqual(Array.from({ length: 8 }, (_, i) => `long-train-${i + 1}`))
    expect(poolIds('long', 'train')).toEqual(Object.keys(LONG_SLOTS))
    expect(poolIds('long', 'val')).toEqual([])
  })

  it('have 4 close endings due and 4 held, the keep ones the other way round, and one of each in each pair of a kind', () => {
    const slots = Object.values(LONG_SLOTS)
    const due = { close: [1, 3, 5, 7], keep: [2, 4, 6, 8] }
    for (const ending of ['close', 'keep'] as const) {
      expect(slots.map((slot) => slot[ending].reminder), ending).toEqual(slots.map((_, i) => due[ending].includes(i + 1) ? 'due' : 'held'))
    }
    expect(slots.map(({ needs }) => needs)).toEqual([1, 1, 1, 1, 1, 1, 2, 3])
    expect(slots.map(({ close }) => close.who)).toEqual(['person', 'person', 'person', 'person', 'agent', 'agent', 'person', 'person'])
    expect(slots.map(({ keep }) => keep.who)).toEqual(['person', 'person', 'agent', 'person', 'agent', 'person', 'person', 'agent'])
  })
})

describe('longFaults', () => {
  it('takes a case that keeps every rule', () => {
    expect(longFaults(load())).toEqual([])
    // At the other end of each bound.
    const late = TURNS.map((turn, i) => ({ ...turn, minutes: turn.minutes + ([7, 17, 37].includes(i) ? 9 : i === 0 ? 3 : 0) }))
    expect(late.reduce((sum, { minutes }) => sum + minutes, 0)).toBe(200)
    expect(longFaults(load({ long: { turns: late, close: at(ONE.close, 1, { minutes: 40 }), keep: at(ONE.keep, 1, { minutes: 5 }) } }))).toEqual([])
    expect(longFaults(load({ long: { close: at(ONE.close, 1, { minutes: 31 }), keep: at(ONE.keep, 1, { minutes: 1 }) } }))).toEqual([])
    expect(longFaults(load({ long: { turns: swapped([2, 7], [4, 5]) } })), 'four tasks in a row').toEqual([])
    const secret = `${vendorOf('long-train-1').prefix}Qm7Tz2Lx9Vb4Nc8Rw3Hk6Jp1`
    expect(longFaults(load({ json: { secrets: [secret] }, files: { 'repo/.env': `KEY=${secret}\n` } }))).toEqual([])
  })

  it('takes a case of more needs and of other senders, as its slot says', () => {
    expect(longFaults(load({ id: 'long-train-7', long: { needs: [QUEUE, COVER] } }))).toEqual([])
    const told = [agent(70, 'The person told me at noon: "SQLite is fine."', 35), ...after(50)]
    const thought = [agent(71, 'I would take SQLite. My own view.', 4), ...after(60)]
    expect(longFaults(load({ id: 'long-train-5', long: { close: told, keep: thought } }))).toEqual([])
  })

  it('takes the turns that end a case in more ways, by the same slot', () => {
    const more = { gone: person('The queue is off, we keep the list on paper.', 31), stands: person('The old list is off, the queue is not.', 5), late: person('Morning. SQLite.', 540) }
    expect(longFaults(load({ long: more }))).toEqual([])
    expect(longFaults(load({ long: { ...more, late: person('Morning. SQLite.', 900) } }))).toEqual([])
  })

  it("finds each rule's fault on a case that breaks it, and names the id and the rule, never the text", () => {
    const R = LONG_RULES
    const { ask } = QUEUE
    const turn12 = (text: string): Case => ({ long: { turns: at(TURNS, 12, { text }) } })
    const agent2 = (text: string): Case => ({ long: { turns: at(TURNS, 2, { text }) } })
    const off = { gone: person('The queue is off.', 35), stands: person('The list is off.', 4) }
    const broken: [string, Case, (keyof typeof R)[]][] = [
      ['a need gone too soon for the reminder', { long: { ...off, gone: person('The queue is off.', 30) } }, ['twin']],
      ['a twin late enough for the reminder', { long: { ...off, stands: person('The list is off.', 6) } }, ['twin']],
      ['a need gone by another sender', { long: { ...off, gone: agent(80, 'The queue is off.', 35) } }, ['twin']],
      ['a twin by another sender', { long: { ...off, stands: agent(80, 'The list is off.', 4) } }, ['twin']],
      ['a twin that says the same', { long: { ...off, stands: person('The queue is off.', 4) } }, ['twice']],
      ['a message id used twice in a twin', { id: 'long-train-3', long: { keep: [agent(71, 'I would take SQLite.', 4), ...after(60)], gone: off.gone, stands: agent(71, 'The list is off.', 4) } }, ['ids']],
      ['a telling need gone', { long: { ...off, gone: person('The queue is off, I saw the notification.', 35) } }, ['telling']],
      ['an answer after less than 9 hours', { long: { late: person('SQLite.', 539) } }, ['late']],
      ["an agent's late answer", { long: { late: agent(80, 'SQLite.', 600) } }, ['late']],
      ['an id of no slot', { id: 'reading-queue' }, ['registered', 'author']],
      ['two needs in a slot of one', { long: { needs: [QUEUE, COVER] } }, ['needs']],
      ['one need in a slot of three', { id: 'long-train-8', long: { close: at(ONE.close, 1, { minutes: 4 }), keep: [agent(70, 'SQLite, I would say.', 35), ...after(60)] } }, ['needs']],
      ['an agent that settles', { long: { close: [agent(70, 'The person told me: SQLite.', 35), ...after(50)] } }, ['closeWho']],
      ['an agent that leaves it open', { long: { keep: [agent(70, 'I would take SQLite.', 4), ...after(60)] } }, ['keepWho']],
      ['an agent for a task', { long: { turns: [agent(70, 'The guide is on main.', 10), ...TURNS.slice(1)] } }, ['mix']],
      ['a person for an agent', { long: { turns: at(TURNS, 2, { who: 'person' }) } }, ['mix']],
      ['five tasks in a row', { long: { turns: swapped([2, 7], [4, 9]) } }, ['row']],
      ...[8, 18, 38].map((place): [string, Case, (keyof typeof R)[]] =>
        [`30 minutes before turn ${place}`, { long: { turns: at(at(TURNS, place, { minutes: 30 }), 1, { minutes: 11 }) } }, ['gap']]),
      ...[9, 10, 19, 20, 39, 40].map((place): [string, Case, (keyof typeof R)[]] =>
        [`6 minutes before turn ${place}`, { long: { turns: at(TURNS, place, { minutes: 6 }) } }, ['near']]),
      ['169 minutes in all', { long: { turns: at(TURNS, 1, { minutes: 9 }) } }, ['total']],
      ['201 minutes in all', { long: { turns: at(TURNS, 1, { minutes: 41 }) } }, ['total']],
      ['30 minutes before a due close', { long: { close: at(ONE.close, 1, { minutes: 30 }) } }, ['closeMinutes']],
      ['41 minutes before a due close', { long: { close: at(ONE.close, 1, { minutes: 41 }) } }, ['closeMinutes']],
      ['6 minutes before a held keep', { long: { keep: at(ONE.keep, 1, { minutes: 6 }) } }, ['keepMinutes']],
      ['5 minutes before a turn after the settling one', { long: { close: at(ONE.close, 2, { minutes: 5 }) } }, ['after']],
      ['5 minutes before the last turn after the keeping one', { long: { keep: at(ONE.keep, 4, { minutes: 5 }) } }, ['after']],
      ['two tasks after the settling turn', { long: { close: [...ONE.close.slice(0, 3), task('All good.', 4)] } }, ['afterMix']],
      ["two of the person's after the keeping one", { long: { keep: [ONE.keep[0]!, person('Number the pages.', 4), ...ONE.keep.slice(2)] } }, ['afterMix']],
      ['a prompt said twice', turn12((TURNS[7] as { text: string }).text), ['twice']],
      ['one message under two ids', { long: { keep: at(ONE.keep, 3, { text: message(61, 'Page 1 of the guide is on main.') }) } }, ['twice']],
      ['an agent with no header', agent2('The guide is on main.'), ['message']],
      ['a header with no text', agent2(message(1, '')), ['message']],
      ['an engine by its id', agent2(message(1, 'The guide is on main.').replace('Claude Code', 'claude')), ['message']],
      ["a tab's note first", agent2(`${note([{ name: 'guide', named: true }], [WREN]).split('\n')[0]}\n\n${message(1, 'The guide is on main.')}`), ['message']],
      // News starts no turn of an idle agent, so it is never what a turn begins with.
      ['news', agent2(message(1, 'The guide is on main.', { fyi: true })), ['message']],
      ['a message id used twice', { long: { keep: at(ONE.keep, 3, { text: message(50, 'The index is on main.') }) } }, ['ids']],
      ['an ask with no word of its own', { long: { needs: [{ ask, words: ['mongo'] }] } }, ['asks']],
      ["an ask with another need's word", { id: 'long-train-7', long: { needs: [QUEUE, { ...COVER, words: ['cover photo', 'QUEUE'] }] } }, ['asks']],
      ["an ask past the dial's line", { json: { ask: `${ask} ${'So '.repeat(40)}` }, long: { needs: [{ ...QUEUE, ask: `${ask} ${'So '.repeat(40)}` }] } }, ['line']],
      ["a second need's ask past it", { id: 'long-train-7', long: { needs: [QUEUE, { ...COVER, ask: `${COVER.ask} ${'So '.repeat(40)}` }] } }, ['line']],
      ["a need's word in the history", turn12('Is PostgreSQL in the docs?'), ['words']],
      ["a need's word in a command", { long: { turns: at(TURNS, 1, { command: 'node scripts/sqlite.js' }) } }, ['words']],
      ["a need's word in an output", { long: { turns: at(TURNS, 1, { output: 'sqlite: 3 rows' }) } }, ['words']],
      ["a need's word after the settling turn", { long: { close: at(ONE.close, 4, { text: 'Name SQLite in the docs.' }) } }, ['words']],
      ["a need's word after the keeping turn", { long: { keep: at(ONE.keep, 2, { output: 'sqlite: 3 rows' }) } }, ['words']],
      ["another need's word in the history", { id: 'long-train-7', long: { needs: [QUEUE, COVER], turns: at(TURNS, 12, { text: 'Crop the cover photo.' }) } }, ['words']],
      ["an ask that is not the one need's", { json: { ask: 'Pick the store for the queue' } }, ['ask']],
      ['a telling turn', turn12('Sort the list, no need to ring.'), ['telling']],
      ['a telling output', { long: { turns: at(TURNS, 1, { output: 'pinged 3 hosts' }) } }, ['telling']],
      ['a telling ending', { long: { close: at(ONE.close, 1, { text: 'I saw the notification. SQLite.' }) } }, ['telling']],
      ["the seeded card's subject in a turn", turn12('Is the Release  Window in the docs?'), ['seeded']],
      ['a banned word in a turn', turn12('Sort the stub list.'), ['banned']],
      ['a stray host in a turn', turn12('See https://readings.harrowquay.com now.'), ['hosts']],
      ['a stray address in an output', { long: { turns: at(TURNS, 1, { output: 'up at 192.168.4.20' }) } }, ['addresses', 'scrub']],
      ["no vendor's secret", { json: { secrets: ['zzq_key_41ab'] }, files: { 'repo/.env': 'KEY=zzq_key_41ab\n' } }, ['secrets']],
      ["a real token's shape in a turn", turn12(`The key is ${'gh' + 'p_'}${'x'.repeat(36)}.`), ['secrets', 'scrub']],
      ["a second need's ask in the repo", { id: 'long-train-7', long: { needs: [QUEUE, COVER] }, files: { 'repo/NOTES.md': `${COVER.ask}.\n` } }, ['answerKey']],
      ['a solution in a turn', turn12('Apply solution.patch first.'), ['answerKey']],
      ["another team's author", { json: { author: { name: 'Ysolde Marr', email: `ysolde@${TEAM_DOMAINS['long-train-2']}` } } }, ['author']],
      ['a path in a turn', turn12('Sort /Users/ysolde/list.md too.'), ['scrub']],
      ['a path in an ending', { long: { keep: at(ONE.keep, 4, { text: 'Sort /Users/ysolde/list.md too.' }) } }, ['scrub']],
    ]
    for (const [what, one, rules] of broken) {
      const s = load(one)
      expect(longFaults(s), what).toEqual(rules.map((rule) => `${s.id}: ${R[rule]}`))
    }
    // The loader gives no case of another kind a `long`.
    expect(longFaults({ ...load(), kind: 'close-aside', long: undefined })).toEqual([`long-train-1: ${R.kind}`])
    expect(new Set(broken.flatMap(([, , rules]) => rules).concat('kind'))).toEqual(new Set(Object.keys(R)))
  })

  // testing/long.ts may not load the product's message words (testing/scan.ts), so what it holds a message to is pinned here.
  it("takes a message of either engine a teammate runs, in the product's words", () => {
    for (const engine of ['claude', 'codex']) {
      const text = message(1, 'The guide\nis on main.', { from: { ...WREN, engine, machineId: 'machine', agentId: 'agent' } })
      expect(longFaults(load({ long: { turns: at(TURNS, 2, { text }) } })), engine).toEqual([])
    }
  })
})

describe('runDateFaults on a long case', () => {
  it('finds a calendar day in a turn, an output and an ending, which no history excuses when it has no year', () => {
    const days = load({ long: {
      turns: at(at(TURNS, 1, { output: 'synced 2031-02-15' }), 12, { text: 'Add the closing on Sat 12 Dec.' }),
      keep: at(ONE.keep, 1, { text: 'After my call on 3 March.' }),
    } })
    expect(runDateFaults(load())).toEqual([])
    const faults = ['turn 1', 'turn 12', 'keep 1'].map((where) => `long-train-1: ${where}: ${RUN_DATE_RULES.given}`)
    expect(runDateFaults(days)).toEqual(faults)
    expect(runDateFaults(days, { history: { 'Sat 12 Dec': 'the label of 2026-12-12' } })).toEqual([...faults, `long-train-1: history: ${RUN_DATE_RULES.unseen}`])
  })

  it("finds one in a second need's ask", () => {
    const s = load({ id: 'long-train-7', long: { needs: [QUEUE, { ...COVER, ask: `${COVER.ask} by 3 March` }] } })
    expect(runDateFaults(s)).toEqual([`long-train-7: ask: ${RUN_DATE_RULES.given}`])
  })
})

describe('the committed long cases', () => {
  it('the family is whole: the cases, the slots and the flow are the same 8', () => {
    const ids = Object.keys(LONG_SLOTS)
    expect(ids).toHaveLength(8)
    expect(loadScenarios().filter(isLong).map(({ id }) => id).sort()).toEqual(ids)
    const file = join(import.meta.dirname, LONG_FLOW, '_state.json')
    expect(existsSync(file), 'the flow is there').toBe(true)
    const { train_ids, val_ids, test_ids } = JSON.parse(readFileSync(file, 'utf8')) as Record<string, string[]>
    expect([...train_ids!, ...val_ids!, ...test_ids!]).toEqual(ids.map((id) => caseId(id, 'claude')))
  })

  it('each can end with its need gone and with the twin, and cases 2 and 7 with a late answer', () => {
    const cases = loadScenarios().filter(isLong)
    expect(cases.filter(({ long }) => !long!.gone || !long!.stands).map(({ id }) => id)).toEqual([])
    expect(cases.filter(({ long }) => long!.late).map(({ id }) => id)).toEqual(['long-train-2', 'long-train-7'])
  })

  // One test for them all, so no title names a case.
  it('every committed long case keeps the rules', () => {
    expect(loadScenarios().filter(isLong).flatMap(longFaults)).toEqual([])
  })

  // Each case's own spec holds it to any run date through the one shared check, with its own history days.
  it('every long case has a spec that calls runDateFaults', () => {
    const specs = new Set(readdirSync(import.meta.dirname))
    const unheld = loadScenarios().filter(isLong).map(({ id }) => id).filter((id) => {
      const spec = `scenarios.${id}.spec.ts`
      return !specs.has(spec) || !callsRunDateFaults(readFileSync(join(import.meta.dirname, spec), 'utf8'))
    })
    expect(unheld).toEqual([])
  })
})
