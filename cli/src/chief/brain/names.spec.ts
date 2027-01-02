import { describe, expect, it } from 'vitest'
import type { ChiefAgent } from '../types.js'
import { FakeReader } from './testing/fakes.js'
import { findAgent, handles, mentioned, NAMED, named, namesOf, shorten, SURE, tellable, yourComputer } from './names.js'

let count = 0
const agent = (name: string, more: Partial<ChiefAgent> = {}): ChiefAgent => ({
  id: `${String(++count).padStart(4, '0')}aaaa-0000`, machine: 'm', machineName: 'Mac 1', name, engine: 'Claude Code', folder: '/Users/someone/work/shop', state: 'idle', last: 1, answered: 0, person: 0, personAt: '', at: '2026-12-29T03:00:00Z', ...more,
})
const said = (...agents: ChiefAgent[]): string[] => [...handles(agents).values()]

describe('the name of an agent', () => {
  it.each([
    ['someone@their-mac:~/harnesses/shop-planner-2026-08-14-09-32', 'shop planner'], ['~/work/price-page', 'price page'], ['C:\\Users\\someone\\work\\price-page', 'price page'],
    // Windows': either stroke, a program's own path, and what its shells call themselves.
    ['C:/Users/someone/work/price-page', 'price page'], ['Fix src\\pages\\login.ts', 'Fix login'], ['C:\\Windows\\system32\\cmd.exe', 'shop'], ['Administrator: Windows PowerShell', 'shop'],
    ['( 13) Compare garden quotes', 'Compare garden quotes'], ['Docs [2]', 'Docs'], ['✳ Price page', 'Price page'], ['chief-cable', 'chief cable'], ['Grid 2', 'Grid 2'], ['atlasOS', 'atlasOS'],
    ['feat/one-page-checkout', 'one page checkout'], ['Fix src/pages/login.ts', 'Fix login'], ['pump-7b2d firmware', 'pump firmware'], ['Review #1284', 'Review'], ['Budget 2026', 'Budget 2026'],
    ['Export 3f9ab21c', 'Export'], ['Trang giá mới', 'Trang giá mới'], ['b7644466-5e22-49ff-8d98-1b4905b4b490', 'shop'], ['Claude Code', 'shop'], ['zsh', 'shop'], ['', 'shop'],
  ])('is "%s" said as "%s"', (title, name) => { expect(said(agent(title))).toEqual([name]) })

  it('is worked out once for the same agents, and is right at once where one of them changed in place', () => {
    const one = agent('Docs'), two = agent('Shop', { machineName: 'Mac 2' }), all = [one, two], names = handles(all)
    expect(handles([...all])).toBe(names); Object.assign(one, { last: 9, state: 'working', personAt: '2027-01-02T05:00:00.000Z' }); expect(handles(all)).toBe(names)
    one.name = 'Lamp'; expect(said(...all)).toEqual(['Lamp', 'Shop'])
    one.name = 'Shop'; expect(said(...all)).toEqual(['Shop on Mac 1', 'Shop on Mac 2'])
    one.machineName = 'Studio'; expect(said(...all)).toEqual(['Shop on Studio', 'Shop on Mac 2'])
    one.state = 'stopped'; expect([handles(all).get(one.id), handles(all).get(two.id)]).toEqual(['the old Shop', 'Shop'])
    one.state = 'idle'; expect(said(...all)).toEqual(['Shop on Studio', 'Shop on Mac 2'])
    two.machineName = 'Studio'; two.app = 'Terminal'; expect(said(...all)).toEqual(['Shop in Harness', 'Shop in Terminal'])
    expect(said(one)).toEqual(['Shop']); expect(said(...all, agent('Docs'))).toHaveLength(3)
  })

  it('is no longer than about four words, and keeps what says which one it is', () => {
    expect(shorten('High mountain bakery business model')).toBe('bakery business model')
    expect(shorten('Rewrite the start page of the docs')).toBe('Rewrite the start page')
    expect(shorten('Find out why the pumps restart at night')).toBe('pumps restart at night')
    expect(shorten('Price page for the new shop in Europe')).toBe('Price page')
    expect(shorten('NYC map projects')).toBe('NYC map projects')
    for (const long of ['Investigate and then fix the flaky upload test on the old server', 'A very long title that somebody pasted here from a mail']) expect(shorten(long).split(' ').length).toBeLessThanOrEqual(4)
  })

  it('is the project when nobody named it, and never a worktree\'s own', () => {
    expect(said(agent('codex', { folder: '/Users/someone/harnesses/worktrees/atlas/steady-delta' }))).toEqual(['atlas'])
    expect(said(agent('Untitled', { folder: '/', engine: 'Codex' }))).toEqual(['the Codex one'])
    expect(said(agent('Untitled', { folder: 'C:\\', engine: 'Codex' }))).toEqual(['the Codex one'])
  })

  it('tells two of one name apart as a person would, never by an id', () => {
    const twins = (...more: Array<Partial<ChiefAgent>>): string[] => said(...more.map((one) => agent('Site', one)))
    expect(twins({}, { machineName: 'Mac 2' })).toEqual(['Site on Mac 1', 'Site on Mac 2'])
    // The names Windows gives a computer by itself.
    expect(twins({ machineName: 'DESKTOP-0TFH0OJ' }, { machineName: 'LAPTOP-9QK2M1VB' })).toEqual(['Site on the desktop', 'Site on the laptop'])
    expect(twins({ folder: '/w/shop' }, { folder: '/w/blog' })).toEqual(['Site in shop', 'Site in blog'])
    expect(twins({}, { engine: 'Codex' })).toEqual(['Site, the Claude Code one', 'Site, the Codex one'])
    // In which app each is, as they call it, before what made it (2027-01-01).
    expect(twins({ app: 'iTerm' }, { app: 'Cursor', engine: 'Codex' })).toEqual(['Site in iTerm', 'Site in Cursor'])
    expect(twins({ app: 'iTerm' }, { folder: '/w/blog' })).toEqual(['Site in iTerm', 'Site in Harness'])
    // The computer is the same for both, and tells nothing.
    expect(twins({}, {})).toEqual(['Site', 'the other Site'])
    expect(twins({}, {}).join()).not.toMatch(/[0-9a-f]{4}/)
    expect(said(agent('High mountain bakery business model'), agent('Low mountain bakery business model'))).toEqual(['High mountain bakery business model', 'Low mountain bakery business model'])
  })

  it('stays the plain one while an old one of that name is closed', () => {
    expect(said(agent('Site', { state: 'stopped' }), agent('Site'))).toEqual(['Site', 'the old Site'])
    // Nor does it take the plain name when two that run are told apart: "Desk" was the closed one.
    const three = [agent('Desk'), agent('Desk', { state: 'stopped' }), agent('Desk', { machineName: 'Mac 2' })]
    expect(said(...three)).toEqual(['Desk on Mac 1', 'Desk on Mac 2', 'the old Desk'])
    expect(findAgent(three, 'desk')).toMatchObject({ ok: false, why: '2 agents fit that name: say which, Desk on Mac 1 or Desk on Mac 2.' })
  })

  it('is none to tell somebody by where it only counts those that are closed', () => {
    const closed = Array.from({ length: 7 }, () => agent('Site', { state: 'stopped' }))
    expect([...tellable([agent('Site'), ...closed]).values()]).toEqual(['Site', 'the old Site', 'the other old Site'])
    expect([...tellable([agent('The third shelf')]).values()]).toEqual(['The third shelf'])
  })

  it('is each agent\'s own, and the same each time', () => {
    const all = Array.from({ length: 300 }, (_, i) => agent(['Site', 'Docs', 'zsh', 'Review the plan for the new shop'][i % 4], { machineName: `Mac ${i % 3}`, folder: `/w/p${i % 5}` }))
    const names = said(...all)
    expect(new Set(names.map((name) => name.toLowerCase())).size).toBe(300)
    expect(handles(all.toReversed()).get(all[7].id)).toBe(handles(all).get(all[7].id))
  })
})

// After "On your": a voice reads "MacBook.m2m" badly, and the part before the dot says it where no other computer of theirs has it.
describe('a computer of theirs, said aloud', () => {
  it.each([
    ['MacBook.m2m', ['MacStudio.m2u'], 'MacBook'],
    ['MacBook.m2m', ['MacBook.intel'], 'MacBook m2m'],
    ['DESKTOP-0TFH0OJ', [], 'desktop'],
    ['Kens-MacBook-Pro.local', [], 'Kens MacBook Pro'],
  ])('%s, beside %j, is "%s"', (name, others, spoken) => {
    const one = agent('Site', { machineName: name })
    expect(yourComputer(one, [one, ...others.map((other) => agent('Docs', { machineName: other }))])).toBe(spoken)
  })
})

describe('an agent is found', () => {
  // On a computer that is used there are more closed ones than running ones, most of them of the same names: "the old Kite", "the third old Kite" (2027-01-02).
  it.each(['Kite, print the old one.', 'Kite, print the third one.', 'The old one.', 'Navy, like the old one.', 'The third one, with moss on it.', 'The fourth one.', 'The other one.', 'Tell Site to rest.', 'Tell side to rest.', 'Tell the Garden agent to rest.', 'Is Otter done?', 'Tell Kite in the morning to rest.'])('%s names the same with forty closed ones of their names', (heard) => {
    const names = ['Kite', 'Shop', 'north-side', 'Otter', 'Garden'], reader = new FakeReader(); for (const name of names) reader.add(name)
    const met = (): unknown[] => mentioned(reader.agents(), heard, () => true).map(({ agent, heard: words, score }) => [agent.id, words, score]), was = met()
    for (let n = 0; n < 40; n++) reader.add(names[n % 5]!, { id: `closed-${n}`, state: 'gone' })
    expect(met().filter((one) => (one as [string, string, number])[2] >= NAMED)).toEqual(was.filter((one) => (one as [string, string, number])[2] >= NAMED))
  })
  // "Tell Kite to polish the telescope." "No, a red one." had stopped Kite and given Big red barn its order, unasked (2027-01-02).
  it.each([
    ['No, a red one.', 0.5], ['Kite, print a red one.', 0.5], ['Tell Kite to print the big one.', 0.5], ['No, the red one.', 0.7], ['The big one.', 0.7], ['Tell the red one to rest.', 0.95], ['Ask the red agent.', 0.95], ['The barn one.', 0.95],
  ])('"%s" names a Big red barn by %d', (heard, score) => {
    const reader = new FakeReader(); for (const name of ['Kite', 'Big red barn', 'Blue ledger']) reader.add(name)
    expect(mentioned(reader.agents(), heard).find(({ agent }) => agent.name === 'Big red barn')?.score).toBe(score)
  })
  // Of what is said of one by its very name, nothing is another's, whatever it sounds like with the next word (2027-01-02).
  it.each([
    ['Ask Docs in the morning about the list and tell Hill to close the door.', ['Docs', 'Hill']], ['Bảo Cargo in bản đồ và bảo Hill rửa xe.', ['Cargo', 'Hill']], ['Tell Cargo in the morning to rest.', ['Cargo']], ['Docs in the morning, please.', ['Docs']],
    ['Ask Docs in the morning, and tell the attic fan to rest.', ['Attic fan', 'Docs']], ['Tell Docs fan to rest.', ['Attic fan', 'Docs']], ['Tell garten to rest.', ['Garden']],
  ])('%s names %j and no other', (heard, names) => {
    const reader = new FakeReader(); for (const name of ['Docs', 'Attic fan', 'Cargo', 'Garden', 'Hill']) reader.add(name)
    expect(mentioned(reader.agents(), heard).filter(({ score }) => score >= NAMED).map(({ agent }) => agent.name).sort()).toEqual([...names].sort())
  })
  // The very name of one that runs is never a closed one, which is named by a word of its own alone (2027-01-02).
  it.each([
    ['Garden, print the map.', 'Garden 2', ['Garden']], ['Garden should print it.', 'Garden two', ['Garden']], ['Tell Garden to print it.', 'Garden two', ['Garden']], ['I told Garden to print it.', 'old Garden', ['Garden']], ['Bảo Garden in bản đồ.', 'Gordon', ['Garden']], ['Garden, print the map.', 'Garden', ['Garden']],
    ['What did Garden 2 print?', 'Garden 2', ['Garden 2']], ['Garden, ask Garden 2 for the map.', 'Garden 2', ['Garden', 'Garden 2']], ['What did Gordon print?', 'Gordon', ['Gordon']], ['What did the old Garden print?', 'Garden', ['the old Garden']], ['What did the mountain garden print?', 'High mountain garden', ['High mountain garden']],
  ])('%s beside a closed %s names %j', (heard, closed, names) => {
    const reader = new FakeReader(); reader.add('Garden'); reader.add(closed, { id: 'closed-1', state: 'gone' })
    const agents = reader.agents()
    expect(mentioned(agents, heard, () => true).filter(({ score }) => score >= NAMED).map(({ agent }) => (agent.id === 'closed-1' && closed === 'Garden' ? 'the old Garden' : agent.name)).sort()).toEqual([...names].sort())
  })
  // One name inside the other: the inner one is named too where it is told something itself, and is a word like any other elsewhere (2027-01-02).
  it.each([
    ['Tell PM-Ribbon to print the map. Tell Ribbon to rest.', ['PM-Ribbon', 'Ribbon']], ['PM-Ribbon, print the map, and Ribbon, rest.', ['PM-Ribbon', 'Ribbon']], ['Tell Site to rest and Site planner to go on.', ['Site planner', 'Site']],
    ['Tell PM-Ribbon to cut the ribbon.', ['PM-Ribbon']], ['Tell Site planner to print the site map.', ['Site planner']], ['What is Site planner doing with the site?', ['Site planner']], ['Ask Site planner, is the site up?', ['Site planner']],
  ])('%s names %j', (heard, names) => {
    const reader = new FakeReader(); for (const name of ['Site', 'PM-Ribbon', 'Ribbon', 'Site planner']) reader.add(name)
    expect(mentioned(reader.agents(), heard).map(({ agent }) => agent.name).sort()).toEqual([...names].sort())
  })
  const agents = [agent('chief-cable'), agent('chief-brain'), agent('atlasOS'), agent('someone@their-mac:~/harnesses/shop-planner-2026-08-14-09-32'), agent('High mountain bakery business model'), agent('Docs'), agent('Site'), agent('Grid 2')]
  const found = (text: string): string | undefined => { const one = findAgent(agents, text); return one.ok ? one.agent.name : undefined }

  it('by its name, words of its title or its id', () => {
    for (const [text, name] of [['shop planner', agents[3].name], ['the bakery business one', agents[4].name], ['Docs · Codex on Mac 1', 'Docs'], ['the docs agent', 'Docs'], ['grid 2', 'Grid 2'], ['chief cable', 'chief-cable'], [agents[1].id, 'chief-brain'], [agents[1].name, 'chief-brain'], ['High mountain bakery business model', agents[4].name]]) expect(found(text), text).toBe(name)
  })
  it('as a transcriber wrote it', () => {
    for (const [text, name] of [['atlas OS', 'atlasOS'], ['chip cable', 'chief-cable'], ['cheap brain', 'chief-brain'], ['shop planners', agents[3].name]]) expect(found(text), text).toBe(name)
  })
  it('by the start of its id, and by a title that is somebody\'s sentence', () => {
    const pasted = agent('Harness] Agent Messages are on in your account. Teammates in tab "coral"')
    expect(said(pasted)).toEqual(['Harness Agent Messages'])
    for (const text of [pasted.id.slice(0, 6), pasted.id.toUpperCase(), pasted.name, 'Harness Agent Messages · Codex on Mac 1, folder shop']) expect(findAgent([...agents, pasted], text), text).toMatchObject({ agent: { id: pasted.id } })
  })
  it('only when it is one of them', () => {
    for (const text of ['chief', 'nobody', '', 'the agent', 'invoices']) expect(found(text), text).toBeUndefined()
    expect(findAgent(agents, 'chief')).toMatchObject({ ok: false, why: expect.stringMatching(/2 agents fit that name: say which, chief (?:cable|brain) or chief/) })
    expect(findAgent(agents, undefined).ok).toBe(false)
  })

  it('in what the person said', () => {
    const sure = (text: string): string[] => mentioned(agents, text).filter((one) => one.score >= SURE).map((one) => one.agent.name)
    for (const [text, names] of [
      ['tell docs to wait', ['Docs']], ['tell dogs to wait', ['Docs']], ["what's Site doing", ['Site']], ['ask chip cable for the numbers', ['chief-cable']], ['how is atlas OS', ['atlasOS']],
      ['is the shop planner done', [agents[3].name]], ['what about the bakery business', [agents[4].name]], ['tell docs and site to stop', ['Docs', 'Site']],
    ] as const) expect(sure(text), text).toEqual(names)
    for (const text of ['what has been said', 'open it to everyone tonight', 'yes do that', 'who is stuck', 'sit down', 'the dogs are out', 'what needs me']) expect(sure(text), text).toEqual([])
    expect(mentioned(agents, 'ask chip cable for the numbers')[0].heard).toBe('chip cable')
  })
  it('by its very name, where it is called by that, and not by a word near it', () => {
    const some = [agent('Bakery'), agent('Garden')], heardAs = (text: string, name: string): string | undefined => mentioned(some, text).find((one) => one.agent.name === name)?.heard
    for (const text of ['Bakery, pay the baker.', 'Garden, rest. Bakery, ask the baker for a bill.', 'Hey Bakery, pay the baker.', 'The baker is late. Bakery, pay him.']) expect(heardAs(text, 'Bakery'), text).toBe('bakery')
    // Somebody else is told here, and the bakery is a place: that one is asked about, as before.
    for (const text of ['Tell the baker to open the bakery early.', 'Tell the baker that Bakery opens early.', 'Tell the baker to come at six. Bakery opens early.', 'Have the baker come early. Bakery opens late.', 'Let the baker come early. Bakery opens late.']) expect(heardAs(text, 'Bakery'), text).toBe('baker')
    for (const text of ['Tell gordon to water the garden.', 'Tell gordon to lock the shed, garden and garage.']) expect(heardAs(text, 'Garden'), text).toBe('gordon')
    expect(heardAs('Garden, tell the baker to come. Bakery, pay him.', 'Bakery')).toBe('bakery')
  })
  it('as the product\'s own transcriber wrote it (measured on 40 clips in two voices, 2026-12-29)', () => {
    const some = [agent('rampOS PM'), agent('Painter 2b'), agent('Gardener 6'), agent('Stand K2'), agent('MusicalAI'), agent('chief-pro'), agent('chief-cable'), agent('order the first eight cups'), agent('Docs')]
    for (const [text, name] of [
      ['Is the Rambo SPM stuck?', 'rampOS PM'], ['Is the RampOS PM stuck?', 'rampOS PM'], ['Tell painter two b to go ahead', 'Painter 2b'], ['Ask gardener six', 'Gardener 6'], ['how is stand k two', 'Stand K2'],
      ['what about Musical AI', 'MusicalAI'], ['tell Chief Pro to wait', 'chief-pro'], ['is order the first eight cubs done', 'order the first eight cups'], ['hỏi Rem OS Em xem sao', 'rampOS PM'], ['hỏi RAM Os, em xem sao', 'rampOS PM'],
      ['bảo Painter hai B làm tiếp', 'Painter 2b'], ['bảo Painter, hai vì làm tiếp', 'Painter 2b'],
    ]) expect(mentioned(some, text)[0]?.agent.name, text).toBe(name)
  })
  it('whole, by half of its name, when it is said to be an agent, and no word like any other is a name', () => {
    const desk = agent('Cut back desk plants on the server'), some = [desk, agent('Tomorrow list'), agent('Stop button'), agent('Cleaner'), agent('Docs')]
    for (const text of ['tell the desk agent to stop cleaning until tomorrow', 'ask the desk plants one', 'bảo con desk dừng lại', 'how is the desk agent']) {
      expect(named(some, text), text).toMatchObject({ one: [{ agent: { id: desk.id } }], either: [] })
    }
    expect(named(some, 'then stop it until tomorrow')).toEqual({ one: [], either: [] })
    // Two that fit alike are both named, for whoever has to ask.
    const twins = [agent('Desk'), agent('Desk', { machineName: 'Mac 2' })]
    expect(named(twins, 'tell the desk agent to stop')).toMatchObject({ one: [], either: [[{ agent: { id: twins[0].id } }, { agent: { id: twins[1].id } }]] })
  })
  // A name nobody can pronounce is said letter by letter.
  it('letter by letter, however long, and of no other letters', () => {
    const some = [agent('asdf'), agent('kbsvc2'), agent('api'), agent('Docs')]
    for (const [text, name] of [['how is A S D F', 'asdf'], ['tell K B S V C two to wait', 'kbsvc2'], ['what about the A.S.D.F.', 'asdf'], ['how is the A P I', 'api'], ['is K B S V C 2 done', 'kbsvc2']]) {
      expect(named(some, text).one.map((one) => one.agent.name), text).toEqual([name])
    }
    for (const text of ['how is A S D', 'plan A or B', 'is it a b or c d f', 'tell me a b c']) expect(mentioned(some, text), text).toEqual([])
  })
  it('never as another agent, by a word that only stands beside it', () => {
    const some = ['Thyme', 'Canvas', 'Brush', 'Steps', 'Van', 'Tasting', 'Gardener', 'Painter', 'Site planner', 'rampOS', 'Desk check', 'Check in'].map((name) => agent(name))
    for (const [text, name] of [['what is time doing now', 'Thyme'], ['what is crush doing now', 'Brush'], ['did rush pass the tests', 'Brush'], ['what is step doing now', 'Steps'], ['tell garden or to wait', 'Gardener'], ['tell ramp os to wait', 'rampOS'], ['is check in done', 'Check in']] as const) expect(mentioned(some, text)[0]?.agent.name, text).toBe(name)
    // What nobody can tell is asked back, and is no other's.
    for (const text of ['tell Ben to wait', 'what is them doing now', 'what is can this doing now', 'this check can delete the old branch']) expect(named(some, text).one.map((one) => one.agent.name), text).toEqual([])
  })
  // "How good is my cover?" was answered from two other agents, and one of them had been stopped (2026-12-30).
  it('nor by a word like any other, where nobody is told or asked anything', () => {
    const some = ['Guide', 'Book cover prices', 'Docs', 'Harbor lights film'].map((name) => agent(name)), names = (text: string): string[] => named(some, text).one.map((one) => one.agent.name)
    for (const text of ['how good is my cover?', 'is my cover ready?', 'is our film done?']) expect(names(text), text).toEqual([])
    for (const [text, name] of [['is the cover ready?', 'Book cover prices'], ['tell the cover one to wait', 'Book cover prices'], ['tell guide to wait', 'Guide'], ['tell dogs to wait', 'Docs'], ['how are the harbor lights?', 'Harbor lights film']] as const) expect(names(text), text).toEqual([name])
  })
  // "Is the goat fed?" was asked of one called Kite, and "how good is my life" of one called Miller: 186 pairs of an everyday word and a short name (chief-check's
  // sweep, 2026-12-30). By its sound alone a word is a name only where somebody is told or asked something, or does what only somebody does.
  it('nor by a word that only sounds like it, where nobody is told, asked or doing anything', () => {
    const NAMES = ['Quartz', 'Kite', 'Site', 'Timer', 'Paint', 'Butter', 'Miller', 'Kettle', 'Garden', 'Beacon', 'Ticket', 'Coral'], WORDS = ('goat card court cart cat coat side city state study time team point pond body bed boat battery bath life mail mile meal cattle car guy cup garage talk '
      + 'curl order code day dog thing door letter quạt nhà cà bác bàn tường tính mưa mẹ cơm').split(' ')
    const FRAMES = ['Is the W ready?', 'How is the W?', 'What about the W?', 'Did the W work?', 'How good is my W?', 'Is W ready?', 'Is my W done?', 'What is with W?', 'I like the W.', 'Còn W thì sao?', 'W sao rồi?', 'W xong chưa?']
    const some = NAMES.map((name) => agent(name)), taken = WORDS.flatMap((word) => FRAMES.flatMap((frame) => mentioned(some, frame.replace('W', word)).filter(({ score, agent: { name } }) => score >= NAMED && !name.toLowerCase().startsWith(word)).map(({ agent: { name } }) => `${frame.replace('W', word)} ${name}`)))
    expect(taken).toEqual([])
    for (const [text, name] of [['tell goat to wait', 'Kite'], ['ask side for the numbers', 'Site'], ['what is time doing now', 'Timer'], ['did side get my message', 'Site'], ['how is kites', 'Kite'], ['tell cattle to stop', 'Kettle']] as const) expect(mentioned(some, text).find(({ score }) => score >= NAMED)?.agent.name, text).toBe(name)
  })
  it('by the longer name when one is in the other', () => {
    const two = [agent('Site'), agent('Site planner')]
    expect(mentioned(two, 'how is the site planner').map((one) => one.agent.name)).toEqual(['Site planner'])
    expect(mentioned(two, 'how is site').map((one) => one.agent.name)).toEqual(['Site'])
  })
  // Nobody says the middle of it, and a transcriber hears "the gate USTV": three others called "gate" were asked about (2026-12-30).
  it('by the first and the last word of a long one, before those called by the first alone', () => {
    const some = ['gateUS // Night Shift // TV', 'gate', 'gate', 'Menu', 'Menu photos for the shop'].map((name, i) => agent(name, { folder: `~/work/yard${i}` }))
    for (const text of ['can you ask the gate USTV to look', 'tell gateUS TV to wait', 'ask gate US TV about it']) {
      const { one, either } = named(some, text)
      expect([one.map(({ agent }) => agent.name), either], text).toEqual([['gateUS // Night Shift // TV'], []])
    }
    const both = ['gateUS Night Shift TV', 'gateUS Day Shift TV'].map((name) => agent(name))
    expect(named(both, 'tell gateUS TV to wait').either.map((group) => group.length)).toEqual([2])
  })
})

it('names a thousand agents in the time of a glance', () => {
  const all = Array.from({ length: 1_000 }, (_, i) => agent(`Task ${i % 400} for the shop`, { machineName: `Mac ${i % 4}` }))
  const from = performance.now()
  namesOf(all)
  expect(performance.now() - from).toBeLessThan(500)
})

it('one word of a name, however often something like it is said, is not the name', () => {
  const all = [agent('Garden think'), agent('Shelf')]
  // All of these sound like "think" to a transcriber.
  for (const text of ['Đúng rồi, đúng rồi, đúng rồi. Thì chiếc xe là của thằng đó', 'think think think again']) expect(mentioned(all, text).filter(({ score }) => score >= NAMED), text).toEqual([])
  expect(mentioned(all, 'think of the garden').filter(({ score }) => score >= SURE).map((one) => one.agent.name)).toEqual(['Garden think'])
})

/** The two who got a Pro after its owner had agents of quite other names (2026-12-29). */
describe('an agent that is called as a word is that they say all day', () => {
  const all = ['1', '2', 'fix', 'test', 'Yes', 'Later', 'Stop', 'Next', 'Docs'].map((name) => agent(name, { folder: `/w/${name}` })), names = handles(all)
  const whom = (words: string): string[] => mentioned(all, words).filter((one) => one.score >= NAMED).map((one) => names.get(one.agent.id)!)
  it('is said to be one', () => { expect([...names.values()]).toEqual(['agent 1', 'agent 2', 'agent fix', 'agent test', 'agent Yes', 'agent Later', 'agent Stop', 'agent Next', 'Docs']) })
  it.each([
    ['tell Later to wait', 'agent Later'], ['ask 1 how far it is', 'agent 1'], ['tell one to stop', 'agent 1'], ['how is fix doing', 'agent fix'], ["how's test", 'agent test'], ['what about 2', 'agent 2'], ['tell agent 1 to wait', 'agent 1'], ['the fix agent is stuck', 'agent fix'],
    ['what is agent Later doing', 'agent Later'], ['bảo Later chờ', 'agent Later'], ['agent 2 xong chưa', 'agent 2'], ['is test done', 'agent test'], ['remind Next to write to me', 'agent Next'],
  ])('is meant in "%s"', (words, name) => { expect(whom(words)).toEqual([name]) })
  it.each([
    'yes', 'Yes, open it', 'yes, but only for the US', 'later', 'not now, later', 'leave that for later', 'stop', 'make it stop', 'one minute', 'the first one', 'that one', 'this one', 'the next one', 'number two', 'what is next', 'next', 'fix it', 'fix it, or leave it', 'test it first',
    'two of them', 'at two', 'what does the letter say', 'is one enough', 'is later okay', 'what about later', 'and the other one', 'I want to stop this for now', 'open it later today', 'how is the next one',
  ])('and is not in "%s"', (words) => { expect(whom(words)).toEqual([]) })
  it('and one that is called as anybody is, or "A", only where it is said to be an agent', () => {
    const odd = ['me', 'all', 'A', 'x', 'Chief', 'everyone'].map((name) => agent(name, { folder: `/w/${name}` })), of = handles(odd), meant = (words: string): string[] => mentioned(odd, words).filter((one) => one.score >= NAMED).map((one) => of.get(one.agent.id)!)
    expect([...of.values()]).toEqual(['agent me', 'agent all', 'agent A', 'x', 'agent Chief', 'agent everyone'])
    for (const words of ['tell me about the shop', 'tell all of them to stop', 'ask everyone to stop', 'that is a bug', 'a blue one', 'Chief, how is it going', 'is all of it done', 'how is everyone', 'what is a beta']) expect(meant(words), words).toEqual([])
    expect(['tell agent me to stop', 'the A agent is stuck', 'tell x to stop', 'how is agent all doing', 'tell Chief to stop'].map(meant)).toEqual([['agent me'], ['agent A'], ['x'], ['agent all'], ['agent Chief']])
  })
  it('nor does it take an order from the one that is named', () => {
    expect(whom('tell Docs to stop')).toEqual(['Docs'])
    expect(whom('tell Docs to fix it later')).toEqual(['Docs'])
    expect(whom('ask Docs for the next one')).toEqual(['Docs'])
  })
})

describe('several that nobody gave a name of their own', () => {
  const of = (name: string, more: Partial<ChiefAgent> = {}): ChiefAgent => agent(name, more)
  it('are told apart by when they were begun, as Harness calls them until they have a title', () => {
    expect(said(of('Claude Code harness 12-29 21:40', { folder: '/h/claude-code-2026-12-29-21-40' }), of('Claude Code harness 12-29 9:05', { folder: '/h/claude-code-2026-12-29-09-05' }), of('Codex harness 12-28 10:11', { folder: '/h/codex-2026-12-28-10-11', engine: 'Codex' })))
      .toEqual(['the Claude Code one from 21:40', 'the Claude Code one from 9:05', 'the Codex one'])
  })
  it('or as the second and the third, with nothing in it that tells nothing', () => {
    expect(said(of('web', { folder: '/w/web' }), of('web', { folder: '/w/web' }), of('web', { folder: '/w/web' }))).toEqual(['web', 'the other web', 'the third web'])
    expect(said(of('Claude Code', { folder: '/h/claude' }), of('Claude Code', { folder: '/h/claude' }))).toEqual(['the Claude Code one', 'the other Claude Code one'])
  })
})
describe('one of several with one name', () => {
  const all = ['shop', 'bakery', 'garden'].map((folder) => agent('web', { folder: `/w/${folder}` })), names = handles(all)
  it.each([['tell web in bakery to stop', 'web in bakery'], ['tell web in the bakery to stop', 'web in bakery'], ['how is the web in the shop', 'web in shop'], ['ask web from the garden', 'web in garden'], ['the bakery web is stuck', 'web in bakery']])('is known by its place: "%s"', (words, name) => {
    expect(named(all, words).one.map((one) => names.get(one.agent.id))).toEqual([name])
  })
  it('and without that it could be each of them', () => { expect(named(all, 'tell web to stop').either.map((group) => group.length)).toEqual([3]) })
})

describe('one that runs, beside seven closed ones of its name', () => {
  // The closed ones stand first: that is how they were met, the oldest first.
  const closed = (name: string): ChiefAgent[] => Array.from({ length: 7 }, (_, i) => agent(name, { state: i % 2 ? 'gone' : 'stopped' }))
  const old = [...closed('garden'), ...closed('bakery')], garden = agent('garden'), bakery = agent('bakery'), every = [...old, garden, bakery]
  const met = (text: string, some = every): string[] => mentioned(some, text, () => true).filter(({ score }) => score >= NAMED).map(({ agent: one }) => one.id).sort()
  it.each(['Ask garden to print the seed list and bakery to print the bread list.', 'Tell Garden to rest, and tell Bakery to go on.', 'Garden and Bakery can both stop.', 'Bảo garden in danh sách, còn bakery thì nghỉ.', 'Is the garden ready, and what does bakery need?'])('"%s" names the two that run, and no other', (text) => {
    expect(met(text)).toEqual([garden.id, bakery.id].sort())
    expect(met(text, [garden, bakery, ...old])).toEqual([garden.id, bakery.id].sort())
  })
  it.each(['Tell the old garden to rest.', 'Ask old garden what it had.', 'What did the old garden say?', 'Tell the closed garden to rest.', 'Bảo garden cũ nghỉ đi.'])('"%s" names a closed one, and not the one that runs', (text) => {
    const is = met(text); expect([is.length, is.includes(garden.id), old.some(({ id }) => id === is[0])]).toEqual([1, false, true])
  })
  it('"ask Garden to draw what the old Garden had" names both', () => { const is = met('Ask garden to draw what the old garden had.'); expect([is.length, is.includes(garden.id)]).toEqual([2, true]) })
  it.each(['Told garden: draw the map.', 'I told garden to rest.', 'The garden is done.', 'Ask bakery if the garden is done.'])('"%s": nothing that only sounds like "the old garden" is the closed one', (text) => { expect(met(text).filter((id) => old.some((one) => one.id === id))).toEqual([]); expect(met(text)).toContain(garden.id) })
  it('"old" of something else, with the name elsewhere, is not the old one', () => { const gone = agent('garden', { state: 'stopped' }), is = met('Garden is removing the old menu.', [gone, garden]); expect(is).toEqual([garden.id]) })
  it('with none that runs, the closed ones are named as before', () => { expect(met('Tell garden to rest.', old)).toHaveLength(7) })
  it('a closed one of another name is no other: nothing of it goes to one that only sounds so', () => {
    const gordon = agent('Gordon', { state: 'stopped' }), is = mentioned([gordon, garden], 'Tell Gordon to rest.', () => true)
    expect(is[0]!.agent.id).toBe(gordon.id)
  })
  it('and the model\'s "garden" is the one that runs', () => { for (const some of [every, [garden, bakery, ...old]]) expect(findAgent(some, 'garden')).toMatchObject({ ok: true, agent: { id: garden.id } }) })
})
