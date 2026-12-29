/**
 * The cloud service against scripted makers: never a real Fo, Devin or Cursor, and a throwaway data folder.
 */
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CloudCore } from '../core/api.js'
import type { CloudHarness } from '../lib/cloudAgents.js'
import type { Bridge } from './bridge.js'
import { SAID_MAX, repositoryOf } from '../lib/cloudAgents.js'
import { questionIn } from './fo.js'
import { cloudCard, nameFor, startCloudService } from './service.js'
import { CloudError, type CloudAdapter, type CloudUpdate } from './types.js'

// Pass-through, each call that could write a file recorded: what a save does to its target.
const fsCalls = vi.hoisted(() => [] as Array<{ call: string; path: unknown; from?: unknown }>)
vi.mock('node:fs', async original => {
  const actual = await original<typeof import('node:fs')>()
  return { ...actual,
    openSync: (...args: Parameters<typeof actual.openSync>) => { fsCalls.push({ call: 'openSync', path: args[0] }); return actual.openSync(...args) },
    writeFileSync: (...args: Parameters<typeof actual.writeFileSync>) => { fsCalls.push({ call: 'writeFileSync', path: args[0] }); return actual.writeFileSync(...args) },
    renameSync: (...args: Parameters<typeof actual.renameSync>) => { fsCalls.push({ call: 'renameSync', path: args[1], from: args[0] }); return actual.renameSync(...args) },
  }
})

const owner = { local: true, owner: true }
let dataDir: string
let clock: number
let timers: Map<number, { fn: () => void; ms: number }>
let nextTimer: number
let doors: { publish: ReturnType<typeof vi.fn>; ask: ReturnType<typeof vi.fn>; unask: ReturnType<typeof vi.fn> }

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'cloud-'))
  clock = Date.parse('2026-10-11T10:00:00Z')
  timers = new Map()
  nextTimer = 1
  doors = { publish: vi.fn(), ask: vi.fn(), unask: vi.fn() }
})
afterEach(() => { vi.restoreAllMocks(); rmSync(dataDir, { recursive: true, force: true }) })

/** A maker whose answers the test scripts, one look at a time. */
function maker(over: Partial<CloudAdapter> = {}) {
  const looks: CloudUpdate[] = []
  const adapter: CloudAdapter & { looks: CloudUpdate[] } = {
    id: 'devin-cloud',
    looks,
    start: vi.fn(async () => ({ remote: { id: 'devin-1' }, links: [{ label: 'Session', url: 'https://app.devin.ai/sessions/1' }] })),
    send: vi.fn(async () => {}),
    poll: vi.fn(async () => looks.shift() ?? { messages: [] }),
    stop: vi.fn(async () => {}),
    ...over,
  }
  return adapter
}

const bridge = (connections: unknown[] = []): Bridge => ({
  connections: vi.fn(async () => connections as never),
  mcpUrl: (code) => `http://bridge/${code}/mcp`,
  api: vi.fn(async () => ({ status: 200, json: {} })),
})

function start(adapters: Record<string, CloudAdapter>, given = bridge(), log: (line: string) => void = () => {}) {
  return startCloudService({
    dataDir, core: doors as unknown as CloudCore, bridge: given, adapters: adapters as never,
    now: () => clock,
    setTimer: (fn, ms) => { const id = nextTimer++; timers.set(id, { fn, ms }); return id },
    clearTimer: (id) => { timers.delete(id as number) },
    log,
  })
}

/** Runs every timer due now, as many times as it takes, then lets the looks settle. */
async function tick(): Promise<void> {
  for (let round = 0; round < 5; round++) {
    const due = [...timers.entries()]
    timers.clear()
    for (const [, timer] of due) timer.fn()
    await new Promise((resolve) => setTimeout(resolve, 0))
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
}

const published = (): CloudHarness[] => doors.publish.mock.calls.at(-1)![0] as CloudHarness[]

describe('names and repositories', () => {
  it('reads a repository from a GitHub address or the pair', () => {
    expect(repositoryOf('https://github.com/acme/api')).toBe('acme/api')
    expect(repositoryOf('https://github.com/acme/api.git')).toBe('acme/api')
    expect(repositoryOf('git@github.com:acme/api.git')).toBe('acme/api')
    expect(repositoryOf('acme/api')).toBe('acme/api')
    expect(repositoryOf('https://gitlab.com/acme/api')).toBeNull()
    expect(repositoryOf(3)).toBeNull()
  })

  it('names a harness by its task\'s first line, short', () => {
    expect(nameFor('\n  fix the flaky login test\nmore', 'devin-cloud')).toBe('fix the flaky login test')
    expect(nameFor('a'.repeat(60), 'fo')).toHaveLength(40)
    expect(nameFor('   ', 'fo')).toBe('Fo')
  })
})

describe('a cloud harness', () => {
  it('starts on its maker, is told to the core, and keeps its conversation', async () => {
    const devin = maker()
    const service = start({ 'devin-cloud': devin })
    const made = await service.port.create({ engine: 'devin-cloud', prompt: 'fix the flaky login test', repositoryUrl: 'https://github.com/acme/api', acuLimit: 3 })
    expect(made.ok).toBe(true)
    expect(devin.start).toHaveBeenCalledWith({ task: 'fix the flaky login test', repository: 'acme/api', options: { acuLimit: 3, model: undefined } })
    const harness = published()[0]
    expect(harness).toMatchObject({ agent: 'devin-cloud', name: 'fix the flaky login test', state: 'working', repository: 'acme/api', messages: 1,
      links: [{ label: 'Session', url: 'https://app.devin.ai/sessions/1' }] })
    expect(made.ok && made.agent).toMatchObject({ id: harness.agentId, location: 'cloud', engine: 'devin-cloud' })
    expect(service.transcript(harness.agentId)).toEqual([{ id: expect.any(String), from: 'person', text: 'fix the flaky login test', at: expect.any(String) }])
    const saved = JSON.parse(readFileSync(join(dataDir, 'cloud', 'harnesses.json'), 'utf8'))
    expect(saved.harnesses[0]).toMatchObject({ remote: { id: 'devin-1' }, harness: { agentId: harness.agentId } })
  })

  it('starts Devin Cloud with no repository, as Devin\'s API allows (#1444)', async () => {
    const devin = maker()
    const service = start({ 'devin-cloud': devin })
    expect(await service.port.create({ engine: 'devin-cloud', prompt: 'reply to the release thread' })).toMatchObject({ ok: true })
    expect(devin.start).toHaveBeenCalledWith({ task: 'reply to the release thread', repository: null, options: { acuLimit: undefined, model: undefined } })
  })

  it('refuses what it cannot start, in words a person reads', async () => {
    const devin = maker({ start: vi.fn(async () => { throw new CloudError('NOT_CONNECTED', 'Add your Devin API key') }) })
    const service = start({ 'devin-cloud': devin, fo: maker({ id: 'fo', start: vi.fn(async () => { throw new Error('boom') }) }) })
    expect(await service.port.create({ engine: 'claude', prompt: 'x' })).toMatchObject({ ok: false, error: 'INVALID_ENGINE' })
    expect(await service.port.create({ engine: 'devin-cloud', prompt: '  ' })).toMatchObject({ ok: false, error: 'INVALID_REQUEST' })
    expect(await service.port.create({ engine: 'cursor-cloud', prompt: 'x' })).toMatchObject({ ok: false, detail: expect.stringContaining('GitHub repository') })
    expect(await service.port.create({ engine: 'devin-cloud', prompt: 'x', repositoryUrl: 'https://gitlab.com/acme/api' })).toMatchObject({ ok: false, error: 'INVALID_REQUEST', detail: expect.stringContaining('not a GitHub repository') })
    expect(devin.start).not.toHaveBeenCalled()
    expect(await service.port.create({ engine: 'devin-cloud', prompt: 'x', repository: 'acme/api' })).toEqual({ ok: false, error: 'NOT_CONNECTED', detail: 'Add your Devin API key' })
    expect(await service.port.create({ engine: 'fo', prompt: 'x' })).toEqual({ ok: false, error: 'UNREACHABLE', detail: 'Fo could not be reached. Try again.' })
    expect(doors.publish).not.toHaveBeenCalled()
  })

  it('reads what its maker says, asks the person when it waits, and stops looking once idle', async () => {
    const devin = maker()
    const service = start({ 'devin-cloud': devin })
    await service.port.create({ engine: 'devin-cloud', prompt: 'fix it', repository: 'acme/api', name: 'login fix' })
    const agentId = published()[0].agentId
    expect(published()[0].name).toBe('login fix')
    devin.looks.push(
      { messages: [{ id: 'm1', text: 'Found a race.', at: '2026-10-11T10:01:00Z' }], state: 'working', activity: 'Reading code' },
      { messages: [{ id: 'm1', text: 'Found a race.', at: '2026-10-11T10:01:00Z' }, { id: 'm2', text: 'Which branch?', at: '2026-10-11T10:02:00Z' }], state: 'needs_input', question: { text: 'Which branch?', choices: ['main', 'dev'] } },
    )
    await tick()
    expect(published()[0]).toMatchObject({ state: 'needs_input', activity: 'Reading code', messages: 3 })
    expect(doors.ask).toHaveBeenCalledWith(agentId, expect.stringMatching(/^cloud_q_/), { text: 'Which branch?', choices: ['main', 'dev'] })
    const requestId = doors.ask.mock.calls[0][1] as string
    // A waiting harness is looked at less often.
    expect([...timers.values()].at(-1)?.ms).toBe(30_000)

    expect(await service.port.answer(agentId, 'cloud_q_stale', { answer: 'main' })).toMatchObject({ ok: false, error: 'STALE_QUESTION' })
    expect(await service.port.answer(agentId, requestId, { answer: 'main' })).toEqual({ ok: true })
    expect(devin.send).toHaveBeenCalledWith({ id: 'devin-1' }, 'main')
    expect(doors.unask).toHaveBeenCalledWith(agentId, requestId)
    expect(published()[0]).toMatchObject({ state: 'working', messages: 4 })

    devin.looks.push({ messages: [{ id: 'm3', text: 'Opened #42.', at: '2026-10-11T10:05:00Z' }], state: 'idle', links: [{ label: 'Pull request #42', url: 'https://github.com/acme/api/pull/42' }], branch: 'devin/fix' })
    await tick()
    expect(published()[0]).toMatchObject({ state: 'idle', branch: 'devin/fix', links: [{ label: 'Pull request #42', url: 'https://github.com/acme/api/pull/42' }] })
    expect(timers.size).toBe(0)
    expect(service.transcript(agentId).map((message) => [message.from, message.text])).toEqual([
      ['person', 'fix it'], ['agent', 'Found a race.'], ['agent', 'Which branch?'], ['person', 'main'], ['agent', 'Opened #42.'],
    ])
  })

  it('says why it cannot reach its maker and looks again later', async () => {
    const devin = maker({ poll: vi.fn(async () => { throw new CloudError('RATE_LIMITED', 'Devin Cloud is busy.') }) })
    const fo = maker({ id: 'fo', poll: vi.fn(async () => { throw new Error('socket') }) })
    const lines: string[] = []
    const service = start({ 'devin-cloud': devin, fo }, bridge(), (line) => lines.push(line))
    await service.port.create({ engine: 'devin-cloud', prompt: 'fix it', repository: 'acme/api' })
    await tick()
    expect(published()[0].activity).toBe('Devin Cloud is busy.')
    expect([...timers.values()][0].ms).toBeGreaterThan(10_000)
    await service.port.create({ engine: 'fo', prompt: 'book a haircut' })
    await tick()
    expect(published().find((harness) => harness.agent === 'fo')!.activity).toBe('Fo could not be reached.')
    expect(lines).toContainEqual(expect.stringMatching(/ look failed \(1\): CloudError RATE_LIMITED$/))
    expect(lines).toContainEqual(expect.stringMatching(/ look failed \(1\): Error$/))
  })

  it('takes words and refuses them when its maker does', async () => {
    const devin = maker()
    const service = start({ 'devin-cloud': devin })
    await service.port.create({ engine: 'devin-cloud', prompt: 'fix it', repository: 'acme/api' })
    const agentId = published()[0].agentId
    expect(await service.port.deliver('cloud_none', 'hi')).toMatchObject({ ok: false, error: 'UNKNOWN_AGENT' })
    expect(await service.port.deliver(agentId, '  ')).toMatchObject({ ok: false, error: 'INVALID_REQUEST' })
    devin.send = vi.fn(async () => ({ run: 'run-2' }))
    expect(await service.requests.cloud_send!({ agentId, text: 'also the tests' }, owner)).toEqual({ ok: true })
    devin.send = vi.fn(async () => { throw new CloudError('BUSY', 'Devin Cloud is still working.') })
    expect(await service.requests.cloud_send!({ agentId, text: 'more' }, owner)).toEqual({ error: 'BUSY', detail: 'Devin Cloud is still working.' })
    // No answer, or one cut off: its maker may have the words (#6057).
    devin.send = vi.fn(async () => { throw new DOMException('The operation timed out.', 'TimeoutError') })
    expect(await service.port.deliver(agentId, 'more')).toEqual({ ok: false, error: 'UNREACHABLE', detail: 'Devin Cloud could not be reached. Try again.' })
    expect(await service.requests.cloud_send!({ agentId, text: 'more' }, { local: false, owner: false })).toEqual({ error: 'OWNER_REQUIRED' })
    const saved = JSON.parse(readFileSync(join(dataDir, 'cloud', 'harnesses.json'), 'utf8'))
    expect(saved.harnesses[0].remote).toEqual({ id: 'devin-1', run: 'run-2' })
  })

  it('stops it where its maker can, and says so where it cannot', async () => {
    const devin = maker()
    const fo = maker({ id: 'fo', stop: undefined })
    const service = start({ 'devin-cloud': devin, fo })
    await service.port.create({ engine: 'devin-cloud', prompt: 'fix it', repository: 'acme/api' })
    await service.port.create({ engine: 'fo', prompt: 'book a haircut' })
    const [devinId, foId] = published().map((harness) => harness.agentId)
    expect(await service.port.stopHarness(devinId)).toEqual({ ok: true })
    expect(devin.stop).toHaveBeenCalledWith({ id: 'devin-1' })
    expect(await service.port.stopHarness(foId)).toEqual({ ok: true, detail: 'Fo keeps working on its own.' })
    expect(published().map((harness) => [harness.state, harness.activity])).toEqual([['stopped', null], ['stopped', 'Fo keeps working on its own.']])
    expect(await service.port.stopHarness('cloud_none')).toMatchObject({ ok: false, error: 'UNKNOWN_AGENT' })
    devin.stop = vi.fn(async () => { throw new CloudError('CLOUD_FAILED', 'Devin Cloud answered 500.') })
    expect(await service.port.stopHarness(devinId)).toEqual({ ok: false, error: 'CLOUD_FAILED', detail: 'Devin Cloud answered 500.' })
  })

  it('renames one in Harness alone, and keeps the name', async () => {
    const devin = maker()
    const service = start({ 'devin-cloud': devin })
    await service.port.create({ engine: 'devin-cloud', prompt: 'fix it', repository: 'acme/api' })
    const [{ agentId, updatedAt }] = published()
    expect(await service.port.rename(agentId, '  Login flake  ')).toEqual({ ok: true })
    expect(published()[0]).toMatchObject({ name: 'Login flake', updatedAt })
    expect(JSON.parse(readFileSync(join(dataDir, 'cloud', 'harnesses.json'), 'utf8')).harnesses[0].harness.name).toBe('Login flake')
    expect(await service.port.rename(agentId, ' ')).toMatchObject({ ok: false, error: 'MISSING_NAME' })
    expect(await service.port.rename('cloud_none', 'x')).toMatchObject({ ok: false, error: 'UNKNOWN_AGENT' })
  })

  it('keeps what it said last for the dial, and finds it in the conversation of a harness saved before it did', async () => {
    const devin = maker()
    const first = start({ 'devin-cloud': devin })
    await first.port.create({ engine: 'devin-cloud', prompt: 'fix it', repository: 'acme/api' })
    expect(published()[0].said).toBeUndefined()
    devin.looks.push({ messages: [{ id: 'm1', text: 'Opened #42.', at: 'x' }], state: 'idle' })
    await tick()
    expect(published()[0].said).toBe('Opened #42.')
    // And those words as the dial's card reads them: worked out here, where the maker is faced, never in the core.
    expect(published()[0].card).toEqual({ recap: 'Opened #42.', text: 'Opened #42.' })
    first.stop()
    const file = join(dataDir, 'cloud', 'harnesses.json')
    const saved = JSON.parse(readFileSync(file, 'utf8'))
    delete saved.harnesses[0].harness.said
    writeFileSync(file, JSON.stringify(saved))
    start({ 'devin-cloud': devin }).republish()
    expect(published()[0].said).toBe('Opened #42.')
    expect(published()[0].card).toEqual({ recap: 'Opened #42.', text: 'Opened #42.' })
    // The card is never saved: it is worked out from what was.
    expect(JSON.stringify(JSON.parse(readFileSync(file, 'utf8')))).not.toContain('"card"')
    // Nothing said at all: nothing to find, and no card.
    saved.harnesses[0].harness.said = null
    writeFileSync(file, JSON.stringify(saved))
    rmSync(join(dataDir, 'cloud', `${saved.harnesses[0].harness.agentId}.jsonl`))
    start({ 'devin-cloud': devin }).republish()
    expect(published()[0].said).toBeNull()
    expect(published()[0].card).toBeNull()
  })

  it('works a card out of words: a headline and the text under it, or none where they hold nothing to show', () => {
    expect(cloudCard('Opened #42.')).toEqual({ recap: 'Opened #42.', text: 'Opened #42.' })
    expect(cloudCard('## Booked\n\nBooked for **9:30** at Hair Lab.')).toEqual({ recap: 'Booked for 9:30 at Hair Lab.', text: 'Booked Booked for 9:30 at Hair Lab.' })
    expect(cloudCard('**  **')).toBeNull()
    expect(cloudCard('')).toBeNull()
  })

  it('reads a maker\'s markdown into the card\'s two lines, and none from words that hold nothing to say', async () => {
    const devin = maker()
    const service = start({ 'devin-cloud': devin })
    await service.port.create({ engine: 'devin-cloud', prompt: 'book it', repository: 'acme/api' })
    devin.looks.push({ messages: [{ id: 'm1', text: '## Booked\n\nBooked for **9:30** at Hair Lab. See you Saturday.', at: 'x' }], state: 'idle' })
    await tick()
    expect(published()[0].card).toEqual({ recap: 'Booked for 9:30 at Hair Lab. See you Saturday.', text: 'Booked Booked for 9:30 at Hair Lab. See you Saturday.' })
    // Told again with nothing new said: the same card, not worked out again.
    const card = published()[0].card
    service.republish()
    expect(published()[0].card).toBe(card)
    // Only markers: something said, and nothing a card can show.
    await service.port.create({ engine: 'devin-cloud', prompt: 'and this', repository: 'acme/api' })
    devin.looks.push({ messages: [{ id: 'm2', text: '**  **', at: 'x' }], state: 'idle' })
    await tick()
    const marked = published().find((row) => row.said === '**  **')
    expect(marked).toBeDefined()
    expect(marked!.card).toBeNull()
  })

  it('is watched again after a restart, and tells a reconnected core everything again', async () => {
    const devin = maker()
    const first = start({ 'devin-cloud': devin })
    await first.port.create({ engine: 'devin-cloud', prompt: 'fix it', repository: 'acme/api' })
    devin.looks.push({ messages: [], state: 'needs_input', question: { text: 'Which branch?', choices: [] } })
    await tick()
    first.stop()
    expect(timers.size).toBe(0)
    // Nothing more is told once stopped.
    const told = doors.publish.mock.calls.length
    first.republish()
    expect(doors.publish.mock.calls.length).toBe(told)

    doors.publish.mockClear()
    doors.ask.mockClear()
    // Still waiting and nothing new said: what it asks is what it last said, asked once.
    devin.looks.push({ messages: [], state: 'needs_input' }, { messages: [], state: 'needs_input' })
    const second = start({ 'devin-cloud': devin })
    expect([...timers.values()][0].ms).toBe(1_000)
    await tick()
    expect(doors.ask).toHaveBeenCalledTimes(1)
    expect(doors.ask.mock.calls[0][2]).toEqual({ text: 'Devin Cloud is waiting for you.', choices: [] })
    second.republish()
    expect(doors.publish).toHaveBeenCalled()
    expect(doors.ask).toHaveBeenCalledTimes(2)
    second.stop()
  })

  it('reads a saved file that is broken or half-written as nothing it cannot use', () => {
    mkdirSync(join(dataDir, 'cloud'), { recursive: true })
    writeFileSync(join(dataDir, 'cloud', 'harnesses.json'), JSON.stringify({ harnesses: [null, { harness: { agentId: 'cloud_x', agent: 'nope' }, remote: { id: 'r' } }, { harness: { agentId: 'cloud_y', agent: 'fo', state: 'idle' }, remote: {} }] }))
    writeFileSync(join(dataDir, 'cloud', 'cloud_x.jsonl'), 'not json\n{"id":"a","from":"agent","text":"hi","at":"x"}\n')
    const service = start({})
    expect(timers.size).toBe(0)
    service.republish()
    expect(published()).toEqual([])
    expect(service.transcript('cloud_x')).toEqual([{ id: 'a', from: 'agent', text: 'hi', at: 'x' }])
  })

  it('asks what it last said when it waits with nothing new and nothing asked', async () => {
    const devin = maker()
    const service = start({ 'devin-cloud': devin })
    await service.port.create({ engine: 'devin-cloud', prompt: 'fix it', repository: 'acme/api' })
    devin.looks.push({ messages: [{ id: 'm1', text: 'Shall I also update the docs?', at: 'x' }], state: 'working' }, { messages: [], state: 'needs_input' })
    await tick()
    clock += 1
    for (const [, timer] of timers) timer.fn()
    await new Promise((resolve) => setTimeout(resolve, 0))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(doors.ask.mock.calls.at(-1)![2]).toEqual({ text: 'Shall I also update the docs?', choices: [] })
    service.stop()
  })

  it('keeps the maker\'s status beside its own, and drops it when the person writes or stops', async () => {
    const devin = maker({ start: vi.fn(async () => ({ remote: { id: 'devin-1' }, links: [], update: { messages: [], state: 'starting' as const, providerStatus: { status: 'new', detail: null } } })) })
    const service = start({ 'devin-cloud': devin })
    await service.port.create({ engine: 'devin-cloud', prompt: 'fix it', repository: 'acme/api' })
    const agentId = published()[0].agentId
    const file = join(dataDir, 'cloud', 'harnesses.json')
    expect(published()[0].providerStatus).toEqual({ status: 'new', detail: null })
    expect(JSON.parse(readFileSync(file, 'utf8')).harnesses[0].harness.providerStatus).toEqual({ status: 'new', detail: null })
    // No new messages: the status still moves, and a detail that went away does not stay.
    devin.looks.push({ messages: [], providerStatus: { status: 'running', detail: 'working' } })
    devin.looks.push({ messages: [], providerStatus: { status: 'running', detail: null } })
    await tick()
    expect(published()[0]).toMatchObject({ state: 'starting', providerStatus: { status: 'running', detail: null } })
    devin.looks.push({ messages: [{ id: 'm1', text: 'Done.', at: 'x' }], state: 'idle', providerStatus: { status: 'running', detail: 'finished' } })
    await tick()
    expect(published()[0]).toMatchObject({ state: 'idle', providerStatus: { status: 'running', detail: 'finished' } })
    service.stop()
    doors.publish.mockClear()
    const again = start({ 'devin-cloud': devin })
    again.republish()
    expect(published()[0].providerStatus).toEqual({ status: 'running', detail: 'finished' })
    // A harness saved before this field existed is still a harness.
    const saved = JSON.parse(readFileSync(file, 'utf8'))
    delete saved.harnesses[0].harness.providerStatus
    writeFileSync(file, JSON.stringify(saved))
    again.stop()
    const restarted = start({ 'devin-cloud': devin })
    restarted.republish()
    expect(published()[0].providerStatus).toBeUndefined()
    expect(published()[0]).toMatchObject({ agentId, state: 'idle' })
    devin.looks.push({ messages: [], state: 'working', providerStatus: { status: 'running', detail: 'working' } })
    expect(await restarted.port.deliver(agentId, 'go on')).toEqual({ ok: true })
    await tick()
    expect(published()[0].providerStatus).toEqual({ status: 'running', detail: 'working' })
    doors.ask.mockClear()
    expect(await restarted.port.deliver(agentId, 'and more')).toEqual({ ok: true })
    expect(published()[0].providerStatus).toBeUndefined()
    // The wait just answered is not asked again. The status on that look still replaces the one the send cleared.
    devin.looks.push({ messages: [], state: 'needs_input', question: { text: 'Which branch?', choices: [] }, providerStatus: { status: 'running', detail: 'waiting_for_user' } })
    await tick()
    expect(doors.ask).not.toHaveBeenCalled()
    expect(published()[0]).toMatchObject({ state: 'working', providerStatus: { status: 'running', detail: 'waiting_for_user' } })
    devin.looks.push({ messages: [{ id: 'm2', text: 'I drafted a plan.', at: 'x' }], state: 'stopped', activity: 'The session was stopped by request.', providerStatus: { status: 'suspended', detail: 'user_request' } })
    await tick()
    expect(published()[0]).toMatchObject({ state: 'stopped', activity: 'The session was stopped by request.', providerStatus: { status: 'suspended', detail: 'user_request' } })
    expect(restarted.transcript(agentId).some((message) => message.text === 'I drafted a plan.')).toBe(true)
    await restarted.port.stopHarness(agentId)
    expect(published()[0]).toMatchObject({ state: 'stopped' })
    expect(published()[0].providerStatus).toBeUndefined()
    expect(JSON.parse(readFileSync(file, 'utf8')).harnesses[0].harness.providerStatus).toBeUndefined()
    restarted.stop()
  })

  it('stops looking at one unchanged for a day', async () => {
    const devin = maker()
    const service = start({ 'devin-cloud': devin })
    await service.port.create({ engine: 'devin-cloud', prompt: 'fix it', repository: 'acme/api' })
    clock += 25 * 60 * 60_000
    await tick()
    expect(devin.poll).not.toHaveBeenCalled()
    expect(timers.size).toBe(0)
    service.stop()
  })

  it('looks again at once when its maker waited for news itself (Fo)', async () => {
    const fo = maker({ id: 'fo', start: vi.fn(async () => ({ remote: { id: 'c1', run: '{}' }, links: [], update: { messages: [], state: 'working' as const, waited: true } })) })
    const service = start({ fo })
    await service.port.create({ engine: 'fo', prompt: 'book a haircut' })
    expect([...timers.values()][0].ms).toBe(0)
    fo.looks.push({ messages: [], state: 'working', waited: true })
    await tick()
    expect(fo.poll).toHaveBeenCalled()
    service.stop()
  })
})

describe('what the review found', () => {
  it('cuts a long wait short when the person writes, rather than queueing their words behind it', async () => {
    let aborted = false
    const fo = maker({ id: 'fo', poll: vi.fn((_remote, signal?: AbortSignal) => new Promise<CloudUpdate>((resolve, reject) => {
      signal?.addEventListener('abort', () => { aborted = true; reject(new Error('aborted')) })
    })) })
    const service = start({ fo })
    await service.port.create({ engine: 'fo', prompt: 'book a haircut' })
    const agentId = published()[0].agentId
    for (const [, timer] of timers) timer.fn()
    timers.clear()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(await service.port.deliver(agentId, 'make it 10')).toEqual({ ok: true })
    expect(aborted).toBe(true)
    // Cut short is not a failure: nothing says it could not be reached.
    expect(published()[0].activity).toBeNull()
    service.stop()
  })

  it('is working from the moment the words go, and back where it was when they are refused', async () => {
    let release: () => void = () => {}
    const devin = maker()
    const service = start({ 'devin-cloud': devin })
    await service.port.create({ engine: 'devin-cloud', prompt: 'fix it', repository: 'acme/api' })
    devin.looks.push({ messages: [{ id: 'm1', text: 'Done.', at: 'x' }], state: 'idle', activity: null, providerStatus: { status: 'running', detail: 'finished' } })
    await tick()
    const agentId = published()[0].agentId
    expect(published()[0].state).toBe('idle')
    // Fo answers its `ask_fo` with its whole reply: the person sees it working all that time.
    devin.send = vi.fn(() => new Promise<void>((resolve) => { release = resolve }))
    const sent = service.port.deliver(agentId, 'and the docs')
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(published()[0]).toMatchObject({ state: 'working', activity: null })
    expect(published()[0].providerStatus).toBeUndefined()
    release()
    expect(await sent).toEqual({ ok: true })
    expect([...timers.values()].map((timer) => timer.ms)).toEqual([2_000])
    devin.looks.push({ messages: [{ id: 'm2', text: 'Docs too.', at: 'x' }], state: 'idle', activity: 'Finished', providerStatus: { status: 'running', detail: 'finished' } })
    await tick()
    devin.send = vi.fn(async () => { throw new CloudError('BUSY', 'Devin Cloud is still working.') })
    expect(await service.port.deliver(agentId, 'more')).toMatchObject({ ok: false, error: 'BUSY' })
    expect(published()[0]).toMatchObject({ state: 'idle', activity: 'Finished', providerStatus: { status: 'running', detail: 'finished' } })
    // Not saved while it was only told.
    expect(JSON.parse(readFileSync(join(dataDir, 'cloud', 'harnesses.json'), 'utf8')).harnesses[0].harness.state).toBe('idle')
    service.stop()
  })

  it('reads a reply that came with the words at once, not after the wait', async () => {
    let ready = true
    const fo = maker({ id: 'fo', answered: () => ready })
    const service = start({ fo })
    await service.port.create({ engine: 'fo', prompt: 'weather in New York?' })
    expect([...timers.values()].map((timer) => timer.ms)).toEqual([0])
    fo.looks.push({ messages: [{ id: 'f1', text: 'Rain, 15°C.', at: 'x' }], state: 'idle' })
    await tick()
    expect(await service.port.deliver(published()[0].agentId, 'and tomorrow?')).toEqual({ ok: true })
    expect([...timers.values()].map((timer) => timer.ms)).toEqual([0])
    ready = false
    expect(await service.port.deliver(published()[0].agentId, 'and Sunday?')).toEqual({ ok: true })
    expect([...timers.values()].map((timer) => timer.ms)).toEqual([2_000])
    service.stop()
  })

  it('never looks again at once at a maker that answered at once', async () => {
    const fo = maker({ id: 'fo' })
    const service = start({ fo })
    await service.port.create({ engine: 'fo', prompt: 'book a haircut' })
    fo.looks.push({ messages: [], state: 'working', waited: true })
    const due = [...timers.values()]
    timers.clear()
    for (const timer of due) timer.fn()
    await new Promise((resolve) => setTimeout(resolve, 0))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect([...timers.values()].map((timer) => timer.ms)).toEqual([5_000])
    service.stop()
  })

  it('takes a question\'s answer once, and asks it again when the maker did not take it', async () => {
    const devin = maker()
    const service = start({ 'devin-cloud': devin })
    await service.port.create({ engine: 'devin-cloud', prompt: 'fix it', repository: 'acme/api' })
    const agentId = published()[0].agentId
    devin.looks.push({ messages: [{ id: 'm1', text: 'Which branch?', at: 'x' }], state: 'needs_input', question: { text: 'Which branch?', choices: ['main'] } })
    await tick()
    const requestId = doors.ask.mock.calls[0][1] as string
    const [first, second] = await Promise.all([service.port.answer(agentId, requestId, { answer: 'main' }), service.port.answer(agentId, requestId, { answer: 'main' })])
    expect([first.ok, second.ok]).toEqual([true, false])
    expect(devin.send).toHaveBeenCalledTimes(1)
    // Refused by the maker: the question stands again, under a new id.
    devin.looks.push({ messages: [{ id: 'm2', text: 'And the tests?', at: 'x' }], state: 'needs_input', question: { text: 'And the tests?', choices: [] } })
    await tick()
    const again = doors.ask.mock.calls.at(-1)![1] as string
    devin.send = vi.fn(async () => { throw new CloudError('BUSY', 'Devin Cloud is still working.') })
    expect(await service.port.answer(agentId, again, { answer: 'yes' })).toMatchObject({ ok: false, error: 'BUSY' })
    expect(doors.ask.mock.calls.at(-1)![2]).toEqual({ text: 'And the tests?', choices: [] })
    service.stop()
  })

  it('does not ask again the wait the person just answered', async () => {
    const devin = maker()
    const service = start({ 'devin-cloud': devin })
    await service.port.create({ engine: 'devin-cloud', prompt: 'fix it', repository: 'acme/api' })
    const agentId = published()[0].agentId
    devin.looks.push({ messages: [{ id: 'm1', text: 'Which branch?', at: 'x' }], state: 'needs_input', question: { text: 'Which branch?', choices: [] } })
    await tick()
    await service.port.answer(agentId, doors.ask.mock.calls[0][1] as string, { answer: 'main' })
    doors.ask.mockClear()
    // Devin has not caught up: still "waiting for you", nothing new said.
    devin.looks.push({ messages: [], state: 'needs_input' })
    await tick()
    expect(doors.ask).not.toHaveBeenCalled()
    expect(published()[0].state).toBe('working')
    service.stop()
  })

  it('makes one harness for one New Harness, however often the window asks', async () => {
    let release!: () => void
    const devin = maker({ start: vi.fn(() => new Promise((resolve) => { release = () => resolve({ remote: { id: 'd1' }, links: [] }) })) as never })
    const service = start({ 'devin-cloud': devin })
    const request = { engine: 'devin-cloud', prompt: 'fix it', repository: 'acme/api', creationId: 'c-1' }
    const first = service.port.create(request)
    const retried = service.port.create(request)
    release()
    const [a, b] = await Promise.all([first, retried])
    expect(devin.start).toHaveBeenCalledTimes(1)
    expect(a.ok && b.ok && a.agent.id === b.agent.id).toBe(true)
    const later = await service.port.create(request)
    expect(later.ok && a.ok && later.agent.id === a.agent.id).toBe(true)
    expect(published()).toHaveLength(1)
    service.stop()
  })
})

describe('a key in a cloud agent\'s words', () => {
  // Fake secrets are joined at run time, so no line of source holds a whole token for a secret scanner to flag.
  const fake = (...parts: string[]) => parts.join('')
  const KEY = fake('sk-', 'F4keKey0'.repeat(4))
  /** Whether any 6 characters of [key] show in [text]. */
  const leaks = (text: string, key = KEY) => Array.from({ length: key.length - 5 }, (_, i) => key.slice(i, i + 6)).some((part) => text.includes(part))

  /** A Devin Cloud harness that has said [text]. */
  async function saying(text: string) {
    const devin = maker()
    const service = start({ 'devin-cloud': devin })
    await service.port.create({ engine: 'devin-cloud', prompt: 'fix it', repository: 'acme/api' })
    devin.looks.push({ messages: [{ id: 'm1', text, at: 'x' }], state: 'idle' })
    await tick()
    return { service, harness: published()[0] }
  }

  it('a cloud agent\'s words with a key across 4000: said, its card and its full text hold no fragment', async () => {
    // The key starts at 3990: cut at 4000 first, its first 10 characters would stay.
    const words = `${'a '.repeat(1995)}${KEY} done`
    const { service, harness } = await saying(words)
    // `said` is also the full text the core attaches to the dial's long view.
    expect(leaks(harness.said!)).toBe(false)
    expect(harness.said).toBe(`${'a '.repeat(1995)}[secret] done`.slice(0, SAID_MAX))
    expect(leaks(JSON.stringify(harness.card))).toBe(false)
    // The conversation keeps the words as said: it is read in the app, never sent to a device.
    expect(service.transcript(harness.agentId).at(-1)!.text).toBe(words)
    service.stop()
  })

  it('its card\'s 180 and 250 cuts hold [secret]', async () => {
    // A key long enough to cross the headline's cut at 180 from before the word-boundary rule's 108.
    const long = fake('sk-', 'F4keKey0'.repeat(12))
    const { service, harness } = await saying(`${'a '.repeat(50)}${long} ${'b '.repeat(40)}${'c '.repeat(100)}end.`)
    expect(harness.card!.recap).toContain('[secret]')
    expect(harness.card!.text).toContain('[secret]')
    expect(leaks(harness.card!.recap, long)).toBe(false)
    expect(leaks(harness.card!.text, long)).toBe(false)
    service.stop()
  })

  it('its question from its last words with a key across 500 holds no fragment', async () => {
    const devin = maker()
    const service = start({ 'devin-cloud': devin })
    await service.port.create({ engine: 'devin-cloud', prompt: 'fix it', repository: 'acme/api' })
    // The key starts at 490: cut at 500 first, its first 10 characters would stay.
    devin.looks.push({ messages: [{ id: 'm1', text: `${'a '.repeat(245)}${KEY} done`, at: 'x' }], state: 'working' }, { messages: [], state: 'needs_input' })
    await tick()
    clock += 1
    for (const [, timer] of timers) timer.fn()
    await new Promise((resolve) => setTimeout(resolve, 0))
    await new Promise((resolve) => setTimeout(resolve, 0))
    const asked = doors.ask.mock.calls.at(-1)![2] as { text: string; choices: string[] }
    expect(leaks(asked.text)).toBe(false)
    expect(asked.text).toBe(`${'a '.repeat(245)}[secret] done`.slice(0, 500))
    // A maker's own question is asked masked too.
    devin.looks.push({ messages: [{ id: 'm2', text: 'Which key?', at: 'y' }], state: 'needs_input', question: { text: `Use ${KEY}?`, choices: ['yes', 'no'] } })
    await tick()
    expect(doors.ask.mock.calls.at(-1)![2]).toEqual({ text: 'Use [secret]?', choices: ['yes', 'no'] })
    service.stop()
  })

  it('Fo\'s reply with a key across 500 asks no fragment', async () => {
    const fo = maker({ id: 'fo', start: vi.fn(async () => ({ remote: { id: 'fo-1' }, links: [] })) })
    const service = start({ fo })
    await service.port.create({ engine: 'fo', prompt: 'book it' })
    // The key starts at 490: the question read from the reply (fo.ts) and cut at 500 first, its first 10 characters would stay.
    const reply = `${'a '.repeat(245)}${KEY} done?\n\n1) yes\n2) no`
    fo.looks.push({ messages: [{ id: 'm1', text: reply, at: 'x' }], state: 'needs_input', question: questionIn(reply) })
    await tick()
    const asked = doors.ask.mock.calls.at(-1)![2] as { text: string; choices: string[] }
    expect(leaks(asked.text)).toBe(false)
    expect(asked.text).toBe(`${'a '.repeat(245)}[secret] done?`.slice(0, 500))
    service.stop()
  })

  it('a maker\'s own question with a key across 500 is asked masked, then cut', async () => {
    const devin = maker()
    const service = start({ 'devin-cloud': devin })
    await service.port.create({ engine: 'devin-cloud', prompt: 'fix it', repository: 'acme/api' })
    // Devin's adapter asks its newest words whole (devin.ts): the cut is the service's, after the mask.
    const words = `${'a '.repeat(245)}${KEY} done ${'b '.repeat(100)}`
    devin.looks.push({ messages: [{ id: 'm1', text: words, at: 'x' }], state: 'needs_input', question: { text: words, choices: [] } })
    await tick()
    const asked = doors.ask.mock.calls.at(-1)![2] as { text: string; choices: string[] }
    expect(leaks(asked.text)).toBe(false)
    expect(asked.text).toBe(`${'a '.repeat(245)}[secret] done ${'b '.repeat(100)}`.slice(0, 500))
    service.stop()
  })

  describe('Fo\'s choices with a key', () => {
    const KEY2 = fake('sk-', 'S3condK3y'.repeat(4))
    /** A Fo harness asking with [choices]: its id, a way to ask again, and the request and question the core was asked. */
    async function asking(choices: string[]) {
      const fo = maker({ id: 'fo', start: vi.fn(async () => ({ remote: { id: 'fo-1' }, links: [] })) })
      const service = start({ fo })
      await service.port.create({ engine: 'fo', prompt: 'book it' })
      const agentId = published()[0].agentId
      const offer = async (offered: string[]) => {
        fo.looks.push({ messages: [{ id: `m-${offered.join()}`, text: 'Which key?', at: 'x' }], state: 'needs_input', question: { text: 'Which key?', choices: offered } })
        await tick()
        const [, requestId, question] = doors.ask.mock.calls.at(-1)! as [string, string, { text: string; choices: string[] }]
        return { requestId, question }
      }
      return { fo, service, agentId, offer, ...(await offer(choices)) }
    }

    it('show masked, and the one answered goes to Fo as it offered it', async () => {
      const { fo, service, agentId, requestId, question } = await asking([`use ${KEY}`, 'none'])
      expect(question).toEqual({ text: 'Which key?', choices: ['use [secret]', 'none'] })
      expect(await service.port.answer(agentId, requestId, { answer: 'use [secret]' })).toEqual({ ok: true })
      expect(fo.send).toHaveBeenLastCalledWith(expect.anything(), `use ${KEY}`)
      service.stop()
    })

    it('two that mask the same gain their place first, and each answers as its own', async () => {
      const { fo, service, agentId, requestId, question } = await asking([`use ${KEY}`, `use ${KEY2}`])
      expect(question.choices).toEqual(['(1) use [secret]', '(2) use [secret]'])
      expect(await service.port.answer(agentId, requestId, { answer: '(2) use [secret]' })).toEqual({ ok: true })
      expect(fo.send).toHaveBeenLastCalledWith(expect.anything(), `use ${KEY2}`)
      service.stop()
    })

    it('offered again with other choices that mask the same, the one shown before is refused, not sent as another', async () => {
      const { fo, service, agentId, requestId, offer } = await asking([`use ${KEY}`, 'none'])
      const again = await offer([`use ${KEY2}`, 'none'])
      expect(again.question.choices).toEqual(['use [secret]', 'none'])
      expect(again.requestId).not.toBe(requestId)
      expect(await service.port.answer(agentId, requestId, { answer: 'use [secret]' })).toMatchObject({ ok: false, error: 'STALE_QUESTION' })
      expect(fo.send).not.toHaveBeenCalled()
      service.stop()
    })
  })

  it('its activity text and a failed look\'s text with a key are masked', async () => {
    const devin = maker()
    const service = start({ 'devin-cloud': devin })
    await service.port.create({ engine: 'devin-cloud', prompt: 'fix it', repository: 'acme/api' })
    devin.looks.push({ messages: [], state: 'working', activity: `Exporting ${KEY}` })
    await tick()
    expect(published()[0].activity).toBe('Exporting [secret]')
    devin.poll = vi.fn(async () => { throw new CloudError('CLOUD_FAILED', `Devin Cloud refused ${KEY}.`) })
    await tick()
    expect(published()[0].activity).toBe('Devin Cloud refused [secret].')
    service.stop()
  })

  it('a said this build saved at SAID_MAX reads back as it was, so the core raises no new card', async () => {
    // Masked, then cut at 4000 inside `done`: its last run is a word cut short, not a key.
    const { service, harness: before } = await saying(`${'a '.repeat(1995)}${KEY} done`)
    service.stop()
    expect(before.said).toHaveLength(SAID_MAX)
    const again = start({})
    again.republish()
    // The core tells a harness whose row changed as news (core/agents/cloud.ts `publish`): the row reads back the same.
    expect(published()[0]).toEqual(before)
    again.stop()
  })

  it('a saved said at SAID_MAX ending mid-key reads back with no fragment', () => {
    mkdirSync(join(dataDir, 'cloud'), { recursive: true })
    const saved = (agentId: string, said?: string) => ({ harness: { agentId, agent: 'devin-cloud', name: agentId, state: 'idle', activity: null, repository: null, branch: null, links: [], messages: 2, createdAt: 'x', updatedAt: 'x', ...(said === undefined ? {} : { said }) }, remote: { id: agentId } })
    // Saved by a run that cut before it masked: it ends in the key's first 10 characters.
    const cut = `${'a '.repeat(1995)}${KEY}`.slice(0, SAID_MAX)
    writeFileSync(join(dataDir, 'cloud', 'harnesses.json'), JSON.stringify({ harnesses: [saved('cloud_a', cut), saved('cloud_b')] }))
    // Saved before it kept its last words: they are read from its conversation, a key across 4000.
    writeFileSync(join(dataDir, 'cloud', 'cloud_b.jsonl'), `${JSON.stringify({ id: 'm1', from: 'agent', text: `${'a '.repeat(1995)}${KEY} done`, at: 'x' })}\n`)
    const service = start({})
    service.republish()
    const [a, b] = published()
    expect(leaks(a.said!)).toBe(false)
    expect(a.said).toBe('a '.repeat(1995).trimEnd())
    expect(leaks(b.said!)).toBe(false)
    expect(b.said).toBe(`${'a '.repeat(1995)}[secret] done`.slice(0, SAID_MAX))
    service.stop()
  })
})

describe('what the apps ask', () => {
  it('reads a harness\'s conversation, from where the pane has read to', async () => {
    const devin = maker()
    const service = start({ 'devin-cloud': devin })
    await service.port.create({ engine: 'devin-cloud', prompt: 'fix it', repository: 'acme/api' })
    const agentId = published()[0].agentId
    devin.looks.push({ messages: [{ id: 'm1', text: 'On it.', at: 'x' }], state: 'working' })
    await tick()
    expect(await service.requests.cloud_transcript!({ agentId }, owner)).toMatchObject({ total: 2, messages: [{ from: 'person' }, { from: 'agent', text: 'On it.' }] })
    expect(await service.requests.cloud_transcript!({ agentId, after: 1 }, owner)).toMatchObject({ total: 2, messages: [{ text: 'On it.' }] })
    expect(await service.requests.cloud_transcript!({ agentId: 'cloud_none' }, owner)).toEqual({ error: 'UNKNOWN_AGENT' })
    expect(await service.requests.cloud_transcript!({ agentId }, { local: false, owner: false })).toEqual({ error: 'OWNER_REQUIRED' })
    service.stop()
  })

  it('says which cloud agents are connected here, and how to connect the others', async () => {
    const service = start({}, bridge([{ code: 'fo', name: 'Fo', mcp: 'https://mcp.api.wajo.ai/fo', api: null, state: 'connected' }]))
    const answer = await service.requests.cloud_agents!({}, owner) as { agents: Array<Record<string, unknown>> }
    expect(answer.agents).toEqual([
      { id: 'fo', name: 'Fo', place: "Fo's cloud", kind: 'personal', connected: true },
      { id: 'devin-cloud', name: 'Devin Cloud', place: "Devin's cloud", kind: 'coding', connected: false, connect: expect.stringContaining('add-key Devin') },
      { id: 'cursor-cloud', name: 'Cursor Cloud', place: "Cursor's cloud", kind: 'coding', connected: false, connect: expect.stringContaining('add-key Cursor') },
    ])
    expect(await service.requests.cloud_agents!({}, { local: false, owner: false })).toEqual({ error: 'OWNER_REQUIRED' })
  })
})

describe('the saved list', () => {
  const file = (): string => join(dataDir, 'cloud', 'harnesses.json')
  const create = (service: ReturnType<typeof start>) => service.port.create({ engine: 'devin-cloud', prompt: 'fix it', repository: 'acme/api' })

  it('the save goes through a temporary file renamed onto the target', async () => {
    const service = start({ 'devin-cloud': maker() })
    fsCalls.length = 0
    await create(service)
    const onto = fsCalls.filter(c => c.path === file())
    expect(onto.length).toBeGreaterThan(0)
    expect(onto.every(c => c.call === 'renameSync' && dirname(String(c.from)) === dirname(file()))).toBe(true)
    expect(JSON.parse(readFileSync(file(), 'utf8')).harnesses).toHaveLength(1)
    service.stop()
  })

  it('a file at the old temporary name is left alone', async () => {
    mkdirSync(join(dataDir, 'cloud'), { recursive: true })
    const old = `${file()}.${process.pid}.tmp`
    writeFileSync(old, 'another writer')
    const service = start({ 'devin-cloud': maker() })
    await create(service)
    expect(readFileSync(old, 'utf8')).toBe('another writer')
    expect(JSON.parse(readFileSync(file(), 'utf8')).harnesses).toHaveLength(1)
    service.stop()
  })

  it('a torn harnesses.json is set aside, not written over', async () => {
    mkdirSync(join(dataDir, 'cloud'), { recursive: true })
    writeFileSync(file(), '{"')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const service = start({ 'devin-cloud': maker() })
    await create(service)
    expect(readFileSync(`${file()}.unreadable`, 'utf8')).toBe('{"')
    expect(JSON.parse(readFileSync(file(), 'utf8')).harnesses).toHaveLength(1)
    expect(warn).toHaveBeenCalledWith('[state] harnesses.json could not be read (not valid JSON); kept as harnesses.json.unreadable, starting empty.')
    service.stop()
  })

  // Its last words are looked for in a conversation any line of which may be of another shape: none stops the start.
  it('a harness saved before it kept its last words starts beside a conversation with lines of another shape', () => {
    mkdirSync(join(dataDir, 'cloud'), { recursive: true })
    const saved = (agentId: string) => ({ harness: { agentId, agent: 'devin-cloud', name: agentId, state: 'idle', activity: null, repository: null, branch: null, links: [], messages: 2, createdAt: 'x', updatedAt: 'x' }, remote: { id: agentId } })
    writeFileSync(file(), JSON.stringify({ harnesses: [saved('cloud_a'), saved('cloud_b'), saved('cloud_c')] }))
    writeFileSync(join(dataDir, 'cloud', 'cloud_a.jsonl'), 'null\n')
    writeFileSync(join(dataDir, 'cloud', 'cloud_b.jsonl'), '{"id":"m1","from":"agent","text":"Opened #42.","at":"x"}\n{"id":"m2","from":"agent","text":7,"at":"x"}\n')
    writeFileSync(join(dataDir, 'cloud', 'cloud_c.jsonl'), '{"id":"m1","from":"agent","text":"Done.","at":"x"}\n')
    const service = start({})
    service.republish()
    expect(published().map((row) => [row.agentId, row.said])).toEqual([['cloud_a', null], ['cloud_b', 'Opened #42.'], ['cloud_c', 'Done.']])
    service.stop()
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('a harnesses.json this account cannot read is not written over', async () => {
    const first = start({ 'devin-cloud': maker() })
    await create(first)
    first.stop()
    const before = readFileSync(file(), 'utf8')
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    chmodSync(file(), 0o000)
    const service = start({ 'devin-cloud': maker() })
    await create(service)
    service.stop()
    chmodSync(file(), 0o600)
    expect(readFileSync(file(), 'utf8')).toBe(before)
  })
})
