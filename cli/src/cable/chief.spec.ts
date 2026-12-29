import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ChiefThreads } from './chiefThreads.js'
import { ChiefPolicy } from './chiefPolicy.js'
import { Chief, chiefContext, createRelay } from './chief.js'
import type { readTeam } from './chiefLive.js'
import type { NeedRow } from './needs.js'
import type { SendOutcome } from './cableSession.js'
import type { PlayerSession } from './playerLibrary.js'

const agents: PlayerSession[] = Array.from({ length: 100 }, (_, i) => ({
  id: 'private-' + i,
  name: 'Worker ' + i,
  machineId: 'host-' + (i % 4),
  engine: 'codex',
  status: 'working',
  lastActivityAt: null,
}))
const row = (id: string): NeedRow => ({
  agentId: agents[2].id,
  engine: 'codex',
  text: 'Should I wait?',
  id,
  at: 1,
  takes: true,
  where: 'Mac',
  kind: 'card',
  act: 'v',
})
const draft = { answer: 'Here is my draft.', to: [1, 2], message: 'Check the failing tests.' }
function harness(disk = 200, stateFile?: string, observe?: typeof readTeam, threads?: ChiefThreads, policy?: ChiefPolicy) {
  let roster = agents.slice(),
    needs: NeedRow[] = []
  const sent: Record<string, unknown>[] = []
  const language = {
    ask: vi.fn(async (_text: string, _signal: AbortSignal) => draft),
    speak: vi.fn(async (_text: string, _signal: AbortSignal) => Buffer.alloc(8100)),
  }
  const send = vi.fn(async (_id: string, _text: string): Promise<SendOutcome> => ({ ok: true }))
  const audio = vi.fn(async (chunk: Buffer) => {
    chief.ack(chunk.readUInt32LE(), chunk.readUInt32LE(4) + chunk.length - 12)
  })
  const reply = vi.fn(async (_words: string) => ({ ok: true }))
  const pin = vi.fn((_row: NeedRow) => reply)
  const read = vi.fn(async (_agent: PlayerSession, _kind: 'reports' | 'branch', _signal: AbortSignal): Promise<{ reports?: string[]; branch?: string }> => ({}))
  const bodies = new Map<string, string>()
  const tabs: Array<{ id: string; name: string; agentIds: string[] }> = []
  const reports = vi.fn(async (_id: string): Promise<string[]> => [])
  const update = vi.fn(async (_id: string): Promise<string | undefined> => undefined)
  const chief: Chief = new Chief(language, {
    stateFile,
    policy,
    observe,
    threads,
    projects: {
      read,
      tabs: () => tabs,
      selected: () => tabs[0]?.id,
      reports: async id => (await reports(id)).map(recap => ({ recap, text: bodies.get(id) ?? '' })),
      update,
    },
    name: (id) => agents.find((a) => a.id === id)?.name,
    pin,
    freeGB: async () => disk,
    agents: async () => roster,
    needs: (scope?: 'walk') => (scope === 'walk' ? needs : needs.slice(-20)),
    send,
    audio,
    log: () => {},
    frame: async (msg) => {
      sent.push(msg)
      return true
    },
  })
  return {
    chief,
    bodies,
    read,
    tabs,
    reports,
    update,
    language,
    sent,
    send,
    audio,
    pin,
    reply,
    set: (a: PlayerSession[], n: NeedRow[] = []) => {
      roster = a
      needs = n
    },
  }
}
afterEach(() => vi.useRealTimers())
describe('Chief', () => {
  it.each([true, false])('forgets an item resolved during speaker playback even if its receipt is %s', async ok => {
    vi.useFakeTimers()
    const policy = new ChiefPolicy(join(mkdtempSync(join(tmpdir(), 'chief-')), 'personal.json'))
    const { chief, set, sent } = harness(200, undefined, undefined, undefined, policy)
    chief['port'].played = true
    set(agents, [row('resolved')])
    chief.sync()
    await vi.advanceTimersByTimeAsync(3500)
    const receipt = sent.find(f => f.t === 'chief.cue')!.id
    set(agents, [])
    chief.sync()
    chief.played(receipt, ok)
    await vi.advanceTimersByTimeAsync(65000)
    expect(chief['undelivered'].size).toBe(0)
    expect(policy.feedback('Too early.')).toContain('no recent')
    expect(policy.examples()).toHaveLength(0)
    expect(sent.filter(f => f.t === 'chief.cue')).toHaveLength(1)
    chief.close()
  })

  it.each(['delivered', 'history unavailable', 'refused'] as const)(
    'learns the original and final edited answers only after delivery, once, when %s', async outcome => {
      const policy = new ChiefPolicy(join(mkdtempSync(join(tmpdir(), 'chief-')), 'personal.json'))
      const { chief, set, reply, sent, language } = harness(200, undefined, undefined, undefined, policy)
      const log = vi.spyOn(chief['port'], 'log')
      policy.edit({ op: 'mode', category: 'replies', mode: 'recommend', revision: 0 })
      set(agents, [row('waiting')])
      language.ask.mockResolvedValueOnce({ answer: 'Suggested.', to: [], message: 'Wait for tests.' })
      await chief.control('news', 'waiting')
      expect(policy.examples()).toHaveLength(0)
      expect(sent.at(-1)).toMatchObject({target:'',text:expect.stringContaining('Wait for tests.')})
      if (outcome === 'history unavailable') vi.spyOn(policy, 'record').mockImplementationOnce(() => { throw TypeError('private text') })
      if (outcome === 'refused') reply.mockResolvedValueOnce({ ok: false })
      const id = Number(sent.at(-1)!.id)
      await chief.confirm(id)
      expect(reply).not.toHaveBeenCalled()
      expect(chief.listen()).toBe(true)
      await chief.ask('Change that to Ship the smaller fix.')
      await chief.confirm(id)
      expect(reply).toHaveBeenCalledExactlyOnceWith('Ship the smaller fix.')
      expect(policy.examples()).toEqual(outcome === 'delivered'
        ? [{ prompt: 'Should I wait?', chosen: 'Ship the smaller fix.', rejected: 'Wait for tests.' }] : [])
      expect(policy.view().history).toHaveLength(outcome === 'delivered' ? 1 : 0)
      if (outcome === 'history unavailable') {
        expect(log).toHaveBeenCalledWith(expect.stringMatching(/delivery history unavailable/))
        expect(sent.at(-1)?.text).toContain('I told Worker 2')
      }
      expect(JSON.stringify(log.mock.calls)).not.toContain('private text')
      chief.close()
    })

  it.each(['missing', 'downgrade'] as const)('reads the original decision alone after a %s suggestion', async reason => {
    const policy = new ChiefPolicy(join(mkdtempSync(join(tmpdir(), 'chief-')), 'personal.json'))
    const { chief, set, language, reply, sent } = harness(200, undefined, undefined, undefined, policy)
    policy.edit({ op: 'mode', category: 'replies', mode: 'recommend', revision: 0 })
    set(agents, [row('waiting')])
    language.ask.mockImplementationOnce(async () => {
      if (reason === 'downgrade') policy.edit({ op: 'mode', category: 'replies', mode: 'ask', revision: 1 })
      return { ...draft, message: reason === 'missing' ? '' : 'Turn it off.' }
    })
    await chief.control('news', 'waiting')
    expect(sent.at(-1)).toMatchObject({ question: 'Should I wait?', asker: 'Worker 2', target: '' })
    expect(language.speak.mock.calls[0][0]).not.toMatch(/turn it off|send it/i)
    expect(reply).not.toHaveBeenCalled()
    chief.close()
  })

  it.each(['How are my projects doing?', 'How’s Studio doing?'])(
    'falls back to observed progress when inference fails for “%s”', async question => {
      const { chief, tabs, set, sent, language, reports, send } = harness()
      const log = vi.spyOn(chief['port'], 'log')
      set(agents.slice(0, 3))
      tabs.push({ id: 'studio', name: 'Studio', agentIds: [agents[0].id] })
      reports.mockResolvedValue(['Waiting on a test cable.'])
      language.ask.mockRejectedValueOnce(TypeError('private response'))
      await chief.ask(question)
      expect(sent.at(-1)?.text).toContain('Waiting on a test cable')
      expect(log).toHaveBeenCalledWith(expect.stringMatching(/chief (overview|project summary) unavailable/))
      expect(JSON.stringify(log.mock.calls)).not.toContain('private response')
      expect(send).not.toHaveBeenCalled()
      chief.close()
    })

  it('keeps a valid night setting and low volume if another preference becomes unreadable', async () => {
    const home = mkdtempSync(join(tmpdir(), 'quiet-restore-'))
    const file = join(home, 'desk')
    try {
      const invalid = JSON.stringify({ version: 1, priority: null, style: 42, asleep: true, volume: 25 })
      writeFileSync(file, invalid, { mode: 0o600 })
      const { chief, language, audio } = harness(200, file)
      await chief.control('hello', 0)
      expect(language.speak).not.toHaveBeenCalled()
      const samples = Buffer.alloc(320)
      samples.writeInt16LE(-32768, 0)
      language.speak.mockResolvedValue(samples)
      chief.listen()
      await chief.ask('What changed today?')
      expect(audio.mock.calls.at(-1)![0].readInt16LE(12)).toBe(-8192)
      await chief.ask('Turn it down.')
      expect(language.speak.mock.calls.at(-1)?.[0]).toMatch(/couldn’t save/i)
      expect(audio.mock.calls.at(-1)![0].readInt16LE(12)).toBe(-3932)
      expect(readFileSync(file, 'utf8')).toBe(invalid)
      chief.close()
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
  it('applies a spoken timing correction to the next matching notice offline and keeps both decisions', async () => {
    vi.useFakeTimers()
    const file = join(mkdtempSync(join(tmpdir(), 'timing-')), 'policy')
    const first = harness(200, undefined, undefined, undefined, new ChiefPolicy(file))
    first.set(agents, [row('old')])
    first.chief.sync()
    await vi.advanceTimersByTimeAsync(3500)
    await first.chief.ask('This can wait.')
    expect(first.sent.at(-1)?.text).toMatch(/correction/)
    first.chief.close()

    const policy = new ChiefPolicy(file)
    const { chief, set, sent, language, send } = harness(200, undefined, undefined, undefined, policy)
    const rank = vi.fn(async () => 1)
    Object.assign(language, { rank })
    set(agents, [row('repeat'), { ...row('release'), agentId: agents[1].id, text: 'Release ready?' }])
    chief.sync()
    await vi.advanceTimersByTimeAsync(3500)
    expect(sent.filter(m => m.t === 'chief.focus').at(-1)).toMatchObject({ row:'release', count:2 })
    expect(rank).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
    chief.close()
  })

  it('uses the hosted ranker only for a position and does not follow redirects', async () => {
    const request = vi.fn().mockResolvedValueOnce(Response.json({
      choices: [{ message: { content: JSON.stringify({ first: 2, message: 'Ignored' }) } }],
    }))
    const signal = new AbortController().signal
    const rank = createRelay('test', request).rank!
    expect(await rank('two options', signal)).toBe(2)
    const [url, options] = request.mock.calls[0]
    expect(url).toMatch(/qwen\/v1\/chat\/completions$/)
    expect(options.redirect).toBe('error')
    expect(JSON.parse(options.body)).toMatchObject({ model: 'qwen/qwen4-35b-a3b', max_tokens: 18, stream: false })
  })

  it.each(['ask', 'one', 'quiet', 'priority'] as const)('skips inference for a settled order: %s', async reason => {
    vi.useFakeTimers()
    const policy = new ChiefPolicy(join(mkdtempSync(join(tmpdir(), 'chief-')), 'personal.json'))
    const { chief, set, language } = harness(200, undefined, undefined, undefined, policy)
    const rank = vi.fn(async () => 2)
    Object.assign(language, { rank })
    if (reason === 'ask') policy.edit({ op: 'mode', category: 'alerts', mode: 'ask', revision: 0 })
    if (reason === 'priority') await chief.ask('Remember my priority is release.')
    const first = { ...row('release'), text: 'Release ready?' }
    set(agents, reason === 'one' ? [first] : [first, { ...row('second'), agentId: agents[1].id }])
    chief.sync()
    if (reason === 'quiet') await chief.control('quiet', 0)
    await vi.advanceTimersByTimeAsync(65000)
    expect(rank).not.toHaveBeenCalled()
    chief.close()
  })

  it.each([['after tests pass', /tests passed/], ['when they finish', /turn finished/]] as const)(
    'delivers an event reminder once %s', async (when, match) => {
      vi.useFakeTimers()
      const { chief, set, language } = harness()
      set(agents, [row('decision')])
      chief.sync()
      await chief.control('hello', 0)
      chief.listen()
      await chief.ask('Remind me ' + when)
      language.speak.mockClear()
      chief.stats(agents[2].id, { testsPassed: 8, testsFailed: 0 })
      chief.done(agents[2].id)
      await vi.advanceTimersByTimeAsync(130000)
      expect(language.speak).toHaveBeenCalledOnce()
      expect(language.speak.mock.calls[0][0]).toMatch(match)
      chief.close()
    })

  it.each(['frame', 'speaker', 'cancel', 'storage'] as const)(
    'keeps refused notifications visible and releases the retry slot on %s', async reason => {
      vi.useFakeTimers()
      const { chief, set, language, audio } = harness()
      const port = chief['port']
      port.played = true
      const log = vi.spyOn(port, 'log')
      if (reason === 'storage') port.freeGB = async () => { throw TypeError('private path') }
      if (reason === 'speaker') language.speak.mockRejectedValueOnce(TypeError('private audio'))
      vi.spyOn(port, 'frame').mockImplementation(async frame => {
        if (frame.t === 'chief.cue') {
          if (reason === 'frame' || reason === 'storage') throw TypeError('private frame')
          if (reason === 'cancel') chief.interrupt()
        }
        return true
      })
      set(agents, [row('waiting')])
      chief.sync()
      await chief.control('hello', 0)
      expect(chief['focus'].pending).toHaveLength(1)
      expect(audio).not.toHaveBeenCalled()
      expect(JSON.stringify(log.mock.calls)).not.toContain('private')
      set(agents, [])
      chief.sync()
      expect(chief['undelivered'].size).toBe(0)
      chief.close()
    })

  it('turns this Pro down on the next sample, keeps cached speech clean, and remembers the level through sleep', async () => {
    const home = mkdtempSync(join(tmpdir(), 'quiet-chief-'))
    const file = join(home, 'desk')
    const samples = Buffer.alloc(320)
    samples.writeInt16LE(12000, 0)
    samples.writeInt16LE(-20000, 2)
    const desk = harness(200, file)
    desk.language.speak.mockResolvedValue(samples)
    await desk.chief.ask('Set your volume to 25 percent.')
    const first = desk.audio.mock.calls.at(-1)![0]
    expect([first.readInt16LE(12), first.readInt16LE(14)]).toEqual([3000, -5000])
    expect(samples.readInt16LE(0)).toBe(12000)
    expect(desk.language.ask).not.toHaveBeenCalled()
    await desk.chief.ask('Good night.')
    desk.chief.close()
    const next = harness(200, file)
    next.language.speak.mockResolvedValue(samples)
    await next.chief.control('hello', 0)
    expect(next.audio).not.toHaveBeenCalled()
    expect(next.chief.listen()).toBe(true)
    await next.chief.ask('What changed today?')
    expect(next.audio.mock.calls.at(-1)![0].readInt16LE(12)).toBe(3000)
    await next.chief.ask('Turn it down.')
    await next.chief.ask('What changed today?')
    expect(next.audio.mock.calls.at(-1)![0].readInt16LE(12)).toBeLessThan(3000)
    await next.chief.ask('Set your volume to 120 percent.')
    expect(next.sent.at(-1)?.text).toContain('100')
    expect(next.language.ask).not.toHaveBeenCalled()
    next.chief.close()
    rmSync(home, { recursive:true, force:true })
  })
  it('keeps explicit priority ahead of limits and reads saved preferences back alongside it', async () => {
    const policy = new ChiefPolicy(join(mkdtempSync(join(tmpdir(), 'chief-')), 'personal.json'))
    const { chief, set, sent } = harness(200, undefined, undefined, undefined, policy)
    policy.edit({ op: 'mode', category: 'replies', mode: 'act', revision: 0 })
    await chief.ask('Remember my priority is launch.')
    await chief.ask('Remember that Mirror needs review.')
    await chief.ask('What do you remember about me?')
    expect(sent.at(-1)?.text).toMatch(/launch.*Mirror/)
    set(agents, [{ ...row('goal'), text: 'Launch now?' }, { ...row('quota'), act: 'm' }])
    chief.sync(true)
    expect(sent.filter(f => f.t === 'chief.focus').at(-1)?.row).toBe('goal')
    await chief.ask('Forget everything.')
    expect(policy.mode('replies')).toBe('ask')
    await chief.ask('What do you remember?')
    expect(sent.at(-1)?.text).toMatch(/no saved/i)
    chief.close()
  })
  it('remembers who a follow-up was for until the next recording and sends only the previewed words once', async () => {
    const policy = new ChiefPolicy(join(mkdtempSync(join(tmpdir(), 'chief-')), 'personal.json'))
    const { chief, language, sent, send } = harness(200, undefined, undefined, undefined, policy)
    await chief.ask('Follow up with Worker 7.')
    expect(sent.at(-1)?.text).toMatch(/say/i)
    expect(chief.listen()).toBe(true)
    const message = 'When will the rerun finish?'
    await chief.ask('Say, ' + message)
    chief.finishRecording()
    const preview = sent.at(-1)!
    expect(preview).toMatchObject({ t: 'chief.answer', target: 'Worker 7', text: message })
    expect(language.ask).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
    await Promise.all([chief.confirm(Number(preview.id)), chief.confirm(Number(preview.id))])
    expect(send).toHaveBeenCalledExactlyOnceWith(agents[7].id, message)
    chief.close()
  })
  it.each(['cancel','expired','ambiguous','replaced','blocked','unsafe','too long','before send'] as const)(
    'does not delegate an unverified follow-up: %s', async change => {
      vi.useFakeTimers()
      const policy = new ChiefPolicy(join(mkdtempSync(join(tmpdir(), 'chief-')), 'personal.json'))
      const { chief, language, sent, send, set } = harness(200, undefined, undefined, undefined, policy)
      const person = agents[2]
      const duplicate = [{ ...agents[1], name:'worker 2' }, person]
      await chief.ask('Follow up with Worker 2.')
      if (change === 'expired') vi.advanceTimersByTime(120001)
      if (change === 'ambiguous') set(duplicate)
      if (change === 'replaced') set([{ ...person, machineId: 'different' }])
      if (change === 'blocked') set(agents, [row('new')])
      const text = change === 'too long' ? 'x'.repeat(105)
        : change === 'unsafe' ? 'bad\u0003message' : 'When will it be ready?'
      chief.listen()
      await chief.ask(change === 'cancel' ? 'Never mind.' : 'Say, ' + text)
      chief.finishRecording()
      if (change === 'before send') {
        const preview = sent.at(-1)!
        expect(preview.target).toBe('Worker 2')
        set(duplicate)
        await chief.confirm(Number(preview.id))
      }
      expect(sent.at(-1)?.text).toMatch(/nothing sent/i)
      expect(language.ask).not.toHaveBeenCalled()
      expect(send).not.toHaveBeenCalled()
      chief.close()
    })
  it('checks in with exactly one named session at the level the person chose', async () => {
    const policy = new ChiefPolicy(join(mkdtempSync(join(tmpdir(), 'chief-')), 'personal.json'))
    const { chief, sent, language, send } = harness(200, undefined, undefined, undefined, policy)
    const grant = (mode: 'recommend' | 'act') =>
      policy.edit({ op: 'mode', category: 'followups', mode, revision: policy.view().revision })
    await chief.ask('Follow up with Worker 7.')
    expect(sent.at(-1)?.text).toMatch(/what should I ask Worker 7/i)
    expect(send).not.toHaveBeenCalled()
    grant('recommend')
    await chief.ask('Ask Worker 7 for an update.')
    const preview = sent.at(-1)!
    expect(preview).toMatchObject({ t: 'chief.answer', target: 'Worker 7', text: expect.stringMatching(/blockers/) })
    expect(send).not.toHaveBeenCalled()
    await Promise.all([chief.confirm(Number(preview.id)), chief.confirm(Number(preview.id))])
    expect(send).toHaveBeenCalledExactlyOnceWith(agents[7].id, preview.text)
    grant('act')
    await chief.ask('Follow up with worker 8.')
    expect(send).toHaveBeenCalledTimes(2)
    expect(send).toHaveBeenLastCalledWith(agents[8].id, preview.text)
    expect(policy.view().history[0]?.text).toContain('Worker 8')
    expect(language.ask).not.toHaveBeenCalled()
    chief.close()
  })
  it('blocks ambiguous, terminal and newly unavailable follow-ups and respects revocation while checking', async () => {
    const policy = new ChiefPolicy(join(mkdtempSync(join(tmpdir(), 'chief-')), 'personal.json'))
    policy.edit({ op:'mode', category:'followups', mode:'act', revision:0 })
    const { chief, set, sent, language, send } = harness(200, undefined, undefined, undefined, policy)
    const command = 'Follow up with Worker 2.'
    for (const roster of [
      [...agents, { ...agents[3], name:'worker 2' }],
      [{ ...agents[2], engine:'terminal' }],
      [{ ...agents[2], status:'offline' as const }],
      [],
    ]) {
      set(roster)
      await chief.ask(command)
      expect(sent.at(-1)?.text).toMatch(/nothing sent/i)
    }
    set(agents, [row('wait')])
    await chief.ask(command)
    const list = vi.spyOn(chief['port'], 'agents')
    list.mockResolvedValueOnce(agents).mockImplementationOnce(async () => {
      policy.edit({ op:'mode', category:'followups', mode:'ask', revision: policy.view().revision })
      return agents
    })
    set(agents)
    await chief.ask(command)
    expect(sent.at(-1)?.text).toMatch(/nothing sent/i)
    expect(send).not.toHaveBeenCalled()
    expect(language.ask).not.toHaveBeenCalled()
    chief.close()
  })
  it('recommends a reply on request to open a decision and reads both the question and the suggestion', async () => {
    const policy = new ChiefPolicy(join(mkdtempSync(join(tmpdir(), 'chief-')), 'personal.json'))
    policy.edit({ op:'mode', category:'replies', mode:'recommend', revision:0 })
    const { chief, sent, language, reply, set } = harness(200, undefined, undefined, undefined, policy)
    set(agents, [row('q')])
    language.ask.mockResolvedValueOnce({ answer: 'A suggestion.', to: [1], message: 'Wait for tests.' })
    await chief.control('news', 'q')
    const preview = sent.at(-1)!
    expect(preview).toMatchObject({ t:'chief.answer', target:'', question:'Should I wait?' })
    expect(language.speak.mock.calls.at(-1)?.[0]).toMatch(/Should I wait.*Wait for tests/)
    expect(language.speak.mock.calls.at(-1)?.[0]).not.toContain('Send it')
    await chief.confirm(Number(preview.id))
    expect(reply).not.toHaveBeenCalled()
    chief.listen()
    await chief.ask('Tell them that.')
    expect(reply).toHaveBeenCalledExactlyOnceWith('Wait for tests.')
    chief.close()
  })
  it('still reads the question when the requested suggestion is unavailable', async () => {
    const policy = new ChiefPolicy(join(mkdtempSync(join(tmpdir(), 'chief-')), 'personal.json'))
    policy.edit({ op:'mode', category:'replies', mode:'recommend', revision:0 })
    const { chief, sent, language, reply, set } = harness(200, undefined, undefined, undefined, policy)
    set(agents, [row('q')])
    language.ask.mockRejectedValueOnce(Error('unavailable'))
    await chief.control('news', 'q')
    expect(sent.at(-1)).toMatchObject({ t:'chief.answer', question:'Should I wait?', asker:'Worker 2' })
    expect(language.ask).toHaveBeenCalledOnce()
    expect(reply).not.toHaveBeenCalled()
    chief.close()
  })
  it.each(['ask', 'recommend', 'act'] as const)('keeps a priority question ahead of watched work in %s mode', async mode => {
    vi.useFakeTimers()
    const policy = new ChiefPolicy(join(mkdtempSync(join(tmpdir(), 'chief-')), 'personal.json'))
    policy.edit({ op: 'mode', category: 'alerts', mode, revision: 0 })
    const { chief, language, set } = harness(200, undefined, undefined, undefined, policy)
    await chief.ask('My priority is launch')
    language.speak.mockClear()
    chief['focus'].watch(agents[7].id, agents[7].name)
    chief.summary(agents[7].id, 'Private text from the result')
    set(agents, [{ ...row('one'), text: 'Launch the test?' }])
    chief.sync()
    await vi.advanceTimersByTimeAsync(62000)
    const first = language.speak.mock.calls[0]?.[0]
    expect(first).toMatch(/decision/i)
    expect(first).not.toMatch(/private text/i)
    expect(first.includes('finished')).toBe(mode === 'act')
    await vi.advanceTimersByTimeAsync(60000)
    expect(language.speak).toHaveBeenCalledTimes(mode === 'act' ? 1 : 2)
    expect(chief['focus'].pending).toHaveLength(0)
    chief.close()
  })
  it('leaves time for the usual ranker when a personal model is cold', async () => {
    vi.useFakeTimers()
    const policy = new ChiefPolicy(join(mkdtempSync(join(tmpdir(), 'chief-')), 'personal.json'))
    let finish!: (score: number) => void
    const cold = new Promise<number>(resolve => { finish = resolve })
    vi.spyOn(policy, 'rank').mockReturnValueOnce(cold)
    const { chief, set, sent, language } = harness(200, undefined, undefined, undefined, policy)
    const rank = vi.fn(async () => 2)
    Object.assign(language, { rank })
    set(agents, [row('a'), { ...row('b'), agentId: agents[1].id }])
    chief.sync()
    await vi.advanceTimersByTimeAsync(800)
    expect(rank).toHaveBeenCalledOnce()
    finish(1)
    await vi.advanceTimersByTimeAsync(2700)
    expect(sent.filter(m => m.t === 'chief.focus').at(-1)).toMatchObject({ row: 'b' })
    expect(language.speak).toHaveBeenCalledOnce()
    chief.close()
  })
  it.each(['interrupt','preference','replace','reject','invalid','personal'] as const)(
    'discards stale ranking work or falls back without missing a cue on %s', async change => {
      vi.useFakeTimers()
      const file = join(mkdtempSync(join(tmpdir(), 'chief-')), 'personal.json')
      const policy = new ChiefPolicy(file)
      let finish!: (score?: number) => void
      const personal = new Promise<number | undefined>(resolve => { finish = resolve })
      vi.spyOn(policy, 'rank').mockReturnValueOnce(personal)
      const { chief, language, set, sent } = harness(200, undefined, undefined, undefined, policy)
      const rank = vi.fn(async () => {
        if (change === 'reject') throw new Error('private diagnostic')
        return 90
      })
      Object.assign(language, { rank })
      set(agents, [row('first'), { ...row('second'), agentId: agents[3].id }])
      chief.sync()
      await vi.advanceTimersByTimeAsync(600)
      if (change === 'interrupt') chief.interrupt()
      if (change === 'preference') policy.feedback('Remember that releases first.')
      if (change === 'replace') {
        set(agents, [row('first'), { ...row('new'), agentId: agents[4].id }])
        chief.sync()
      }
      finish(change === 'personal' ? 2 : undefined)
      await vi.advanceTimersByTimeAsync(2900)
      expect(rank).toHaveBeenCalledTimes(change === 'reject' || change === 'invalid' ? 1 : 0)
      expect(sent.filter(m => m.t === 'chief.focus').at(-1)?.row).toBe(change === 'personal' ? 'second' : 'first')
      expect(language.speak).toHaveBeenCalledTimes(change === 'interrupt' ? 0 : 1)
      chief.close()
    })
  it('drops a ranked choice when the person changes their preferences before the cue', async () => {
    vi.useFakeTimers()
    const policy = new ChiefPolicy(join(mkdtempSync(join(tmpdir(), 'chief-')), 'personal.json'))
    const { chief, language, set, sent } = harness(200, undefined, undefined, undefined, policy)
    Object.assign(language, { rank: async () => 2 })
    set(agents, [row('first'), { ...row('second'), agentId:agents[3].id }])
    chief.sync()
    await vi.advanceTimersByTimeAsync(2000)
    policy.feedback('Remember that results can wait.')
    await vi.advanceTimersByTimeAsync(1500)
    expect(sent.filter(f => f.t === 'chief.focus').at(-1)?.row).toBe('first')
    chief.close()
  })
  it('ranks a batch once in the existing window, keeps unchosen questions and never authorizes a send', async () => {
    vi.useFakeTimers()
    const policy = new ChiefPolicy(join(mkdtempSync(join(tmpdir(), 'chief-')), 'personal.json'))
    const { chief, language, send, reply, set, sent } = harness(200, undefined, undefined, undefined, policy)
    const rank = vi.fn(async () => 2)
    Object.assign(language, { rank })
    const b = { ...row('two'), agentId: agents[3].id, text: 'Decide now?' }
    set(agents, [row('one'), b])
    for (let i=0; i<40; i++) chief.sync()
    await vi.advanceTimersByTimeAsync(3500)
    expect(rank).toHaveBeenCalledOnce()
    expect(sent.filter(f => f.t === 'chief.focus').at(-1)?.row).toBe('two')
    expect(send).not.toHaveBeenCalled()
    expect(reply).not.toHaveBeenCalled()
    expect(language.speak.mock.calls[0][0]).toMatch(/2 decisions/)
    chief.close()
  })
  it('drops an obsolete model ranking on replacement and keeps local timing when inference fails', async () => {
    vi.useFakeTimers()
    const policy = new ChiefPolicy(join(mkdtempSync(join(tmpdir(), 'chief-')), 'personal.json'))
    const { chief, language, set, sent } = harness(200, undefined, undefined, undefined, policy)
    const rank = vi.fn(async () => 2)
    Object.assign(language, { rank })
    set(agents, [row('one'), row('two')])
    chief.sync()
    await vi.advanceTimersByTimeAsync(2800)
    set(agents, [row('one'), {...row('two'),text:'A different decision'}])
    chief.sync()
    await vi.advanceTimersByTimeAsync(700)
    expect(sent.filter(f => f.t === 'chief.focus').at(-1)?.row).toBe('one')
    expect(language.speak).toHaveBeenCalledOnce()
    chief.close()
  })
  it('respects explicit memory, scoped feedback, and a literal owner reply with a reply grant', async () => {
    const policy = new ChiefPolicy(join(mkdtempSync(join(tmpdir(), 'chief-')), 'personal.json'))
    const { chief, set, sent, language, reply } = harness(200, undefined, undefined, undefined, policy)
    await chief.ask('Remember that Mirror needs review first.')
    set(agents, [row('one')])
    chief.sync()
    await chief.ask('Who needs me?')
    policy.edit({op:'mode',category:'replies',mode:'act', revision:policy.view().revision})
    await chief.ask('Reply, wait for the tests.')
    expect(reply).toHaveBeenCalledExactlyOnceWith('wait for the tests.')
    expect(policy.view().history[0]?.text).toContain('Worker 2')
    expect(language.ask).not.toHaveBeenCalled()
    await chief.ask('What decisions did you make?')
    expect(sent.at(-1)?.text).toContain('Worker 2')
    await chief.ask('Forget everything.')
    expect(policy.view().preferences).toEqual([])
    expect(policy.view().history).toEqual([])
    chief.close()
  })
  it('ranks a goal before the tray cut and unrelated limits, even as the oldest of 101 questions', async () => {
    const { chief, sent, set } = harness()
    await chief.ask('My priority is Friday launch')
    const goal = { ...row('goal'), text: 'Friday launch: choose a build?' }
    const limit = { ...row('limit'), act: 'm' as const, text: 'Usage limit reached.' }
    set(agents, [goal, ...Array.from({length: 100}, (_, i) => row(String(i))), limit])
    chief.sync(true)
    expect(sent.filter(frame => frame.t === 'chief.focus').at(-1)).toMatchObject({ row: 'goal', count: 102 })
    chief.close()
  })
  it.each(['Turn it down.', 'What changed today?', 'Good night.'])(
    'keeps an unheard question pending during an unrelated request: %s', async words => {
      vi.useFakeTimers()
      const { chief, set, language } = harness()
      set(agents, [row('urgent')])
      chief.sync()
      chief.listen()
      await chief.ask(words)
      chief.finishRecording()
      expect(chief['focus'].pending.map(item => item.row?.id)).toEqual(['urgent'])
      language.speak.mockClear()
      await vi.advanceTimersByTimeAsync(64000)
      if (words === 'Good night.') expect(language.speak).not.toHaveBeenCalled()
      else {
        expect(language.speak).toHaveBeenCalledOnce()
        expect(chief['focus'].pending).toHaveLength(0)
      }
      chief.close()
    })
  it('keeps a different decision pending until its own successful cue', async () => {
    vi.useFakeTimers()
    const { chief, language, set } = harness()
    set(agents, [row('one'), { ...row('limit'), agentId: agents[1].id, act: 'm', text:'Usage limit reached.' }])
    chief.sync()
    await vi.advanceTimersByTimeAsync(3500)
    expect(language.speak.mock.calls[0][0]).toMatch(/limit/i)
    await vi.advanceTimersByTimeAsync(60000)
    expect(language.speak.mock.calls[1]?.[0]).toMatch(/question|answer|decision/i)
    chief.close()
  })
  it('waits for the matching speaker receipt, including a receipt before the last transfer ack', async () => {
    vi.useFakeTimers()
    const { chief, set, sent, audio } = harness()
    chief['port'].played = true
    set(agents, [row('one')])
    chief.sync()
    await vi.advanceTimersByTimeAsync(3500)
    const id = sent.find(frame => frame.t === 'chief.cue')!.id
    expect(audio).toHaveBeenCalledTimes(2)
    expect(chief['focus'].pending).toHaveLength(1)
    chief.played(0, true)
    chief.played(id, 'yes')
    await vi.advanceTimersByTimeAsync(0)
    expect(chief['focus'].pending).toHaveLength(1)
    chief.played(id, false)
    chief.played(id, true)
    await vi.advanceTimersByTimeAsync(0)
    expect(chief['focus'].pending).toHaveLength(1)
    audio.mockImplementation(async chunk => {
      const end = chunk.readUInt32LE(4) + chunk.length - 12
      if (end === chunk.readUInt32LE(8)) chief.played(chunk.readUInt32LE(), true)
      chief.ack(chunk.readUInt32LE(), end)
    })
    await vi.advanceTimersByTimeAsync(60000)
    expect(chief['focus'].pending).toHaveLength(0)
    expect(sent.filter(frame => frame.t === 'chief.cue')).toHaveLength(2)
    chief.close()
  })
  it('times out a silent speaker, retries once and releases playback on disconnect', async () => {
    vi.useFakeTimers()
    const { chief, set, sent } = harness()
    chief['port'].played = true
    set(agents, [row('question')])
    chief.sync()
    await vi.advanceTimersByTimeAsync(63500)
    const cues = sent.filter(frame => frame.t === 'chief.cue')
    expect(cues).toHaveLength(2)
    chief.played(cues[0].id, true)
    await vi.advanceTimersByTimeAsync(0)
    expect(chief['focus'].pending).toHaveLength(1)
    expect(chief['busy']).toBe(true)
    chief.close()
    expect(chief['busy']).toBe(false)
    await vi.advanceTimersByTimeAsync(200000)
    expect(sent.filter(frame => frame.t === 'chief.cue')).toHaveLength(2)
  })
  it('retries a refused cue once, without consuming the request', async () => {
    vi.useFakeTimers()
    const { chief, set, sent } = harness()
    vi.spyOn(chief['port'], 'frame').mockImplementation(async frame => { sent.push(frame); return frame.t !== 'chief.cue' })
    set(agents, [row('question')])
    chief.sync()
    await vi.advanceTimersByTimeAsync(200000)
    expect(sent.filter(frame => frame.t === 'chief.cue')).toHaveLength(2)
    expect(chief['focus'].pending).toHaveLength(1)
    chief.close()
  })
  it.each([
    ['Can you reduce the volume of the Harness Pro device. I’m sleeping now.', 50],
    ['Chief, turn it down, I’m going to bed.', 50],
    ['Volume to 15 percent. Good night.', 15],
    ['I am going to sleep now.', 100],
    ['Good night, Chief.', 100],
    ['Volume to 120 percent. Good night.', 100],
  ] as const)('ends quietly and saves both settings together when asked to sleep with “%s”', async (words, level) => {
    const home = mkdtempSync(join(tmpdir(), 'chief-bedtime-'))
    try {
      const file = join(home, 'desk')
      const { chief, set, language, sent, audio, reply } = harness(200, file)
      set(agents, [row('unheard')])
      chief.sync()
      chief.listen()
      await chief.ask(words)
      expect(language.ask).not.toHaveBeenCalled()
      expect(language.speak).not.toHaveBeenCalled()
      expect(audio).not.toHaveBeenCalled()
      expect(reply).not.toHaveBeenCalled()
      expect(sent.at(-1)).toEqual({ t: 'chief.end' })
      expect(chief['focus'].pending).toHaveLength(1)
      chief.close()
      const state = JSON.parse(readFileSync(file, 'utf8'))
      expect(state.asleep).toBe(true)
      expect(state.volume ?? 100).toBe(level)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })

  it('keeps sleep phrases in a dictated reply literal', async () => {
    const { chief, set, sent } = harness()
    set(agents, [row('waiting')])
    await chief.control('news', 'waiting')
    await chief.ask('Reply, I am going to bed.')
    expect(sent.at(-1)).toMatchObject({ voiceReply: true, text: 'I am going to bed.' })
    expect(chief['desk'].asleep).toBe(false)
    chief.close()
  })

  it('stays silent through overnight updates, a new connection and unlock until I talk to Chief', async () => {
    vi.useFakeTimers()
    const dir = mkdtempSync(join(tmpdir(), 'chief-night-'))
    try {
      const file = join(dir, 'desk.json')
      const one = harness(200, file)
      one.chief.listen()
      await one.chief.ask('Good night, Chief.')
      expect(one.language.speak).not.toHaveBeenCalled()
      expect(one.sent.at(-1)).toMatchObject({ t: 'chief.end' })
      one.chief.close()
      const morning = harness(200, file)
      morning.set(agents, [row('urgent')])
      morning.chief.sync()
      await morning.chief.control('hello', 0)
      await vi.advanceTimersByTimeAsync(60000)
      morning.chief.sleep()
      morning.chief.summary(agents[2].id, 'Test result')
      await vi.advanceTimersByTimeAsync(8 * 3600000)
      morning.chief.wake()
      await vi.advanceTimersByTimeAsync(65000)
      expect(morning.language.speak).not.toHaveBeenCalled()
      expect(morning.sent.filter(f => f.t === 'chief.cue')).toHaveLength(0)
      expect(morning.audio).not.toHaveBeenCalled()
      morning.chief.listen()
      await morning.chief.ask('Who needs me?')
      expect(morning.language.speak).toHaveBeenCalledTimes(1)
      expect(morning.audio).toHaveBeenCalled()
      await morning.chief.ask('Remember I prefer quick answers')
      expect(JSON.parse(readFileSync(file, 'utf8')).asleep).not.toBe(true)
      morning.chief.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
  it.each(['Good morning, Chief.', 'Chief, what did I miss?', 'Good morning, who needs me?'])(
    'opens the first real decision in one turn when I say “%s” after a night offline', async words => {
      vi.useFakeTimers()
      const { chief, set, sent, language, reply, send } = harness()
      await chief.ask('Good night.')
      chief.sleep()
      chief.done(agents[3].id)
      await vi.advanceTimersByTimeAsync(8 * 3600000)
      set(agents, [row('waiting')])
      chief.wake()
      expect(language.speak).not.toHaveBeenCalled()
      expect(chief.listen()).toBe(true)
      await chief.ask(words)
      chief.finishRecording()
      expect(sent.at(-1)).toMatchObject({ asker: 'Worker 2', question: 'Should I wait?', remaining: 1 })
      expect(language.speak.mock.calls[0][0]).toMatch(/1 turn finished.*Worker 2.*Should I wait/)
      expect(language.ask).not.toHaveBeenCalled()
      expect(send).not.toHaveBeenCalled()
      expect(reply).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(65000)
      expect(language.speak).toHaveBeenCalledOnce()
      chief.close()
    })

  it('lets a deliberate tap on a decision speak again after good night', async () => {
    const { chief, set, language } = harness()
    await chief.ask('Goodnight.')
    set(agents, [row('morning')])
    chief.sync()
    await chief.control('news', 'morning')
    expect(language.speak).toHaveBeenCalledTimes(1)
    expect(language.speak.mock.calls.at(-1)?.[0]).toContain('Should I wait?')
    chief.close()
  })
  it('answers from a mid-turn human constraint and a worker observation before a report exists', async () => {
    const threads = new ChiefThreads(async a => [
      { role: 'request', text: a.id === agents[1].id ? 'Use the ceramic hinge.' : 'Unrelated hinge from elsewhere.' },
      { role: 'agent', text: 'The hinge cracked at 24 degrees.' },
    ], () => {})
    const { chief, language, set, tabs } = harness(200, undefined, undefined, threads)
    const team = agents.slice(0, 2)
    set(team)
    tabs.push({ id: 'l', name: 'Studio', agentIds: [agents[1].id] })
    chief.library(team)
    await vi.waitFor(() => expect(threads.forWorker(team[1])).toHaveLength(2))
    await chief.ask('What did I ask for the Studio hinge?')
    const input = language.ask.mock.calls.at(-1)![0]
    expect(input).toContain('ceramic hinge')
    expect(input).toContain('cracked at 24')
    expect(input).not.toContain('Unrelated hinge')
    expect(JSON.parse(input).project.coverage).toMatchObject({ conversations: 1, reported: 0 })
    chief.sleep()
    expect(threads.forWorker(team[1])).toHaveLength(0)
    chief.wake()
    await vi.waitFor(() => expect(threads.forWorker(team[1])).toHaveLength(2))
    chief.close()
  })
  it('finds the buried regression from worker 43 through a flood of PM activity, and isolates the project', async () => {
    const { chief, set, tabs, read, language } = harness()
    const team = agents.slice(0, 48).map((a,i) => i ? a : { ...a, name: 'Orbit // PM' })
    tabs.push({ id: 'orbit', name: 'Orbit', agentIds: team.map(a => a.id) })
    set(agents.slice(48).concat(team))
    read.mockResolvedValue({ reports: ['Reviewing the inbox', 'Planning the meeting', 'Routing other work'] })
    chief.summary(agents[43].id, 'Display review', 'Calibration regressed to 2 of 16 under sunlight.')
    chief.summary(agents[43].id, 'New fixture is ready.')
    chief.summary(agents[65].id, 'Unrelated calibration story')
    for (let i = 0; i < 43; i++) chief.summary(agents[i].id, 'Finished round ' + i)
    for (let i = 0; i < 60; i++) chief.progress(team[0].id, 'Reading message ' + i)
    await chief.ask('How is Orbit doing?')
    let input = language.ask.mock.calls.at(-1)![0]
    expect(input).toContain('Calibration regressed')
    expect(input).not.toContain('Unrelated')
    expect(JSON.parse(input).project.coverage.reported).toBe(44)
    chief.listen()
    await chief.ask('Why did calibration regress?')
    input = language.ask.mock.calls.at(-1)![0]
    expect(input).toContain('2 of 16 under sunlight')
    expect(input.length).toBeLessThan(17000)
    chief.close()
  })
  it('picks up a cold worker beyond the first page without sending the entire roster to the model', async () => {
    const { chief, set, tabs, reports, language } = harness()
    const team = agents.slice(0, 64)
    set(team)
    tabs.push({ id: 'orbit', name: 'Orbit', agentIds: team.map(a => a.id) })
    reports.mockImplementation(async id => id === agents[51].id ? ['Orbit audio failed the long test.'] : ['Ran the build'])
    await chief.ask('How is Orbit audio?')
    const input = language.ask.mock.calls.at(-1)![0]
    expect(input).toContain('Orbit audio failed')
    expect(JSON.parse(input).project.coverage.reported).toBe(64)
    expect(input.length).toBeLessThan(17000)
    chief.close()
  })
  it('keeps a commitment quiet until that same worker reports a test and only brings it up once', async () => {
    vi.useFakeTimers()
    const { chief, language, set, send, reply } = harness()
    set(agents, [row('unblock')])
    chief.sync()
    await chief.control('hello', 0)
    chief.listen()
    await chief.ask('Bring this back after the tests.')
    expect(language.speak.mock.calls.at(-1)?.[0]).toMatch(/test/i)
    language.speak.mockClear()
    chief.stats(agents[12].id, { testsPassed: 27, testsFailed: 0 })
    chief.done(agents[12].id)
    await vi.advanceTimersByTimeAsync(1800000)
    expect(language.speak).not.toHaveBeenCalled()
    chief.stats(agents[2].id, { testsPassed: 13, testsFailed: 0 })
    chief.done(agents[2].id)
    await vi.advanceTimersByTimeAsync(5000)
    expect(language.speak).toHaveBeenCalledOnce()
    expect(language.speak.mock.calls[0][0]).toMatch(/test/i)
    chief.sync()
    await vi.advanceTimersByTimeAsync(1800000)
    expect(language.speak).toHaveBeenCalledOnce()
    expect(send).not.toHaveBeenCalled()
    expect(reply).not.toHaveBeenCalled()
    chief.close()
  })
  it('reminds once at the requested time only if still open', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 0, 3, 14, 45))
    const { chief, language, set } = harness()
    set(agents, [row('deadline')])
    chief.sync()
    await chief.control('hello', 0)
    chief.listen()
    await chief.ask('Remind me at 3 PM.')
    expect(language.speak.mock.calls.at(-1)?.[0]).toMatch(/3:00|15:00/)
    language.speak.mockClear()
    await vi.advanceTimersByTimeAsync(899000)
    expect(language.speak).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(5000)
    expect(language.speak).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(7200000)
    expect(language.speak).toHaveBeenCalledOnce()
    chief.close()
  })
  it('keeps a test invitation distinct from a team rollout even when the model upgrades the claim', async () => {
    const { chief, set, tabs, read, language, sent } = harness()
    const pm = { ...agents[0], name: 'Orbit // PM' }
    tabs.push({ id: 'o', name: 'Orbit', agentIds: [pm.id] })
    set([pm])
    read.mockResolvedValueOnce({ reports: ['The team can start today. Not yet tested on a second real lamp.'] })
    language.ask.mockResolvedValue({ ...draft, answer: 'Orbit is live for the team. Settings fell to 15 of 20.' })
    await chief.ask('How is Orbit doing?')
    expect(sent.at(-1)?.text).toBe('Orbit is ready for team testing. Settings fell to 15 of 20.')
    read.mockResolvedValueOnce({ reports: ['Orbit is live for the team. Settings fell to 15 of 20.'] })
    await chief.ask('Is Orbit live?')
    expect(sent.at(-1)?.text).toBe('Orbit is live for the team. Settings fell to 15 of 20.')
    chief.close()
  })
  it('brings the PM report into the first physical AI lampOS answer even with a busy feed, and digs deeper on demand', async () => {
    const { chief, set, tabs, read, language, send } = harness()
    const pm = { ...agents[81], name: 'lampOS // PM' }
    set([...agents.slice(0, 60), pm])
    tabs.push({ id: 'lamp', name: 'lampOS', agentIds: [agents[2].id, pm.id] },
      { id: 'phy', name: 'Physical AI', agentIds: [agents[3].id] })
    chief.progress(pm.id, 'Reading the report')
    chief.summary(pm.id, 'Work continues')
    read.mockResolvedValue({ reports: ['Arm off until motion tests.', 'Lamp_privateexample ' + 'more '.repeat(99) + 'Voice settings fell to 15 of 20.', 'Mail awaits review.'] })
    await chief.ask('Progress on Physical AI Lamp OS?')
    expect(read).toHaveBeenCalledTimes(1)
    expect(read.mock.calls[0].slice(0, 2)).toEqual([pm, 'reports'])
    const input = language.ask.mock.calls.at(-1)![0]
    expect(JSON.parse(input).project.name).toBe('lampOS')
    expect(input).toContain('Voice settings fell to 15 of 20')
    expect(input).toContain('Arm off')
    expect(input).not.toMatch(/privateexample|private-|Physical AI",/)
    read.mockResolvedValue({ reports: ['New result. 19 of 20 after recalibration.'] })
    chief.listen()
    await chief.ask('Tell me more about the settings.')
    const next = JSON.parse(language.ask.mock.calls.at(-1)![0])
    expect(next.project.manager.reports[0]).toContain('19 of 20')
    expect(next.history[0].user).toMatch(/Physical AI/)
    chief.listen()
    await chief.ask('What went wrong with voice settings?')
    expect(JSON.parse(language.ask.mock.calls.at(-1)![0]).project?.name).toBe('lampOS')
    expect(send).not.toHaveBeenCalled()
    chief.close()
  })
  it('answers the latest Harness Pro branch question from the owning checkout without asking the model', async () => {
    const { chief, set, tabs, read, language, sent } = harness()
    const worker = { ...agents[1], name: 'Harness Pro v2' }
    set([worker, agents[0]])
    tabs.push({ id: 'h', name: 'Harness', agentIds: [agents[0].id, worker.id] })
    read.mockResolvedValueOnce({ branch: 'team/live-pro' }).mockResolvedValueOnce({ branch: 'team/next-pro' })
    await chief.ask('What branch is the latest Harness Pro code on?')
    expect(sent.at(-1)?.text).toContain('team/live-pro')
    expect(read.mock.calls[0].slice(0,2)).toEqual([worker, 'branch'])
    chief.listen()
    await chief.ask('And which branch?')
    expect(sent.at(-1)?.text).toContain('team/next-pro')
    expect(language.ask).not.toHaveBeenCalled()
    chief.close()
  })
  it('reads a decision that cannot take a voice reply and keeps it in the count', async () => {
    const { chief, language, set, sent, send, reply } = harness()
    set(agents, [{ ...row('read-only'), kind: 'wait', act: '', text: 'Pick a board?' },
      { ...row('reply'), agentId: agents[3].id }])
    chief.sync()
    await chief.control('hello', 0)
    chief.listen()
    await chief.ask('What are they?')
    expect(sent.at(-1)).toMatchObject({ remaining: 2, question: 'Pick a board?' })
    chief.listen()
    await chief.ask('Next')
    expect(sent.at(-1)).toMatchObject({ remaining: 1, question: 'Should I wait?' })
    expect(send).not.toHaveBeenCalled()
    expect(reply).not.toHaveBeenCalled()
    expect(language.ask).not.toHaveBeenCalled()
    chief.close()
  })
  it('reads the questions directly after the three-decision alert when I ask what are they', async () => {
    const { chief, set, language, sent, send, reply } = harness()
    set(agents, [2, 3, 4].map(i => ({ ...row('decision' + i), text: 'Should we run trial ' + i + '?', agentId: agents[i].id })))
    chief.sync()
    await chief.control('hello', 0)
    expect(language.speak.mock.calls.at(-1)![0]).toContain('3 decisions')
    chief.listen()
    await chief.ask('What are they?')
    expect(sent.at(-1)).toMatchObject({ t: 'chief.answer', remaining: 3, question: 'Should we run trial 2?' })
    chief.listen()
    await chief.ask('Next')
    expect(sent.at(-1)).toMatchObject({ remaining: 2, question: 'Should we run trial 3?' })
    expect(language.ask).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
    expect(reply).not.toHaveBeenCalled()
    chief.close()
  })
  it('refreshes a named project for the reason behind the headline and masks the short card body', async () => {
    const { chief, tabs, set, reports, language, send, bodies } = harness()
    set([agents[0], agents[1]])
    tabs.push({ id: 'studio', name: 'Studio', agentIds: [agents[0].id] })
    chief.summary(agents[0].id, 'Testing the new panel')
    chief.progress(agents[0].id, 'Measuring brightness')
    await chief.ask('How’s Studio doing?')
    expect(reports).not.toHaveBeenCalled()
    reports.mockResolvedValue(['Testing the new panel'])
    bodies.set(agents[0].id, 'USB fixture missing. Lamp_privateexample ' + 'x'.repeat(500))
    chief.listen()
    await chief.ask('What’s holding it up?')
    expect(reports.mock.calls).toEqual([[agents[0].id]])
    const input = language.ask.mock.calls.at(-1)![0]
    expect(input).toContain('USB fixture missing')
    expect(input).not.toMatch(/privateexample|x{251}/)
    expect(send).not.toHaveBeenCalled()
    chief.close()
  })
  it('keeps a project blocker ahead of a later cosmetic update from another worker', async () => {
    const { chief, tabs, language } = harness()
    tabs.push({ id: 'studio', name: 'Studio', agentIds: agents.slice(0, 3).map(a => a.id) })
    chief.progress(agents[0].id, 'Release blocked on a USB cable for the screen test')
    chief.progress(agents[1].id, 'Resized a button')
    await chief.ask('How are my projects doing?')
    const context = JSON.parse(language.ask.mock.calls.at(-1)![0])
    expect(context.overview.projects[0].current).toContain('USB cable')
    chief.close()
  })
  it('rebuilds a morning brief after lock, midnight and reconnect without saving reports or spending calls overnight', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 6, 3, 23, 30))
    const dir = mkdtempSync(join(tmpdir(), 'chief-morning-'))
    try {
      const file = join(dir, 'local.json')
      const one = harness(200, file)
      one.chief.sleep()
      one.chief.summary(agents[0].id, 'Proof printed')
      one.chief.summary(agents[1].id, 'Green ink ordered')
      expect(one.language.ask).not.toHaveBeenCalled()
      expect(one.reports).not.toHaveBeenCalled()
      one.chief.wake()
      await one.chief.ask('Remember I prefer short answers')
      one.chief.close()
      expect(readFileSync(file, 'utf8')).not.toMatch(/Proof printed|Green ink ordered|private-/)
      vi.setSystemTime(new Date(2026, 6, 4, 7, 0))
      const { chief, set, tabs, reports, language, send } = harness(200, file)
      set(agents.slice(0, 3), [row('ink')])
      tabs.push({ id: 'q', name: 'Print', agentIds: [agents[0].id] },
        { id: 'r', name: 'Ink', agentIds: [agents[1].id, agents[2].id] })
      reports.mockImplementation(async id => id === agents[0].id ? ['Proof printed', 'Old plan'] : ['Red ink delivered'])
      await chief.ask('What changed overnight?')
      const context = JSON.parse(language.ask.mock.calls.at(-1)![0])
      expect(context.overview?.projects).toEqual(expect.arrayContaining([
        expect.objectContaining({ name: 'Print', reported: 'Proof printed', observedMinutesAgo: 450 }),
        expect.objectContaining({ name: 'Ink', question: 'Should I wait?' }),
      ]))
      expect(context.overview.projects.find((p: { name: string }) => p.name === 'Ink').observedMinutesAgo).toBeUndefined()
      expect(JSON.stringify(context)).not.toMatch(/private-|Old plan/)
      expect(language.ask).toHaveBeenCalledTimes(1)
      expect(send).not.toHaveBeenCalled()
      chief.listen()
      await chief.ask('And Print?')
      expect(JSON.parse(language.ask.mock.calls.at(-1)![0]).project.work[0].observedMinutesAgo).toBe(450)
      vi.setSystemTime(new Date(2026, 6, 4, 13, 0))
      await chief.ask('How is Print?')
      expect(language.ask.mock.calls.at(-1)![0]).not.toContain('observedMinutesAgo')
      chief.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
  it('answers a coverage question locally, excluding shells and sleeping computers', async () => {
    const { chief, set, sent, send, language } = harness()
    set([agents[1], agents[2], { ...agents[3], status: 'offline' }, { ...agents[4], engine: 'terminal' }])
    await chief.ask('Chief, are you tracking all my sessions?')
    expect(sent.at(-1)?.text).toBe('I see 2 sessions on 2 computers. I can’t verify the rest.')
    expect(language.ask).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
    chief.close()
  })

  it('starts a briefing with the decision from a session outside every team', async () => {
    const { chief, set, tabs, language, send } = harness()
    set(agents.slice(0, 5), [row('solo')])
    tabs.push({ id: 'paint', name: 'Painting', agentIds: [agents[0].id] })
    chief.progress(agents[0].id, 'Choosing pigments')
    chief.progress(agents[4].id, 'Blocked on a supply order')
    await chief.ask('How are my projects doing?')
    const { overview } = JSON.parse(language.ask.mock.calls.at(-1)![0])
    expect(overview.projects[0]).toMatchObject({ name: 'Worker 2', question: 'Should I wait?' })
    expect(overview.projects).toContainEqual(expect.objectContaining({ name: 'Worker 4', current: 'Blocked on a supply order' }))
    expect(overview.projects).toContainEqual(expect.objectContaining({ name: 'Painting' }))
    expect(send).not.toHaveBeenCalled()
    chief.close()
  })

  it('briefs a desk with no lead names or team tabs and leaves unrelated sessions out of the follow-up', async () => {
    const { chief, set, language, reports, send } = harness()
    set([{ ...agents[0], name: 'Alpine // Glass' }, { ...agents[1], name: 'Alpine // Frame' },
      { ...agents[2], name: 'Shipping' }], [row('question')])
    reports.mockImplementation(async id => id === agents[2].id ? ['Crates ready'] : ['Glass sample arrived'])
    await chief.ask('How are my projects doing?')
    const { overview } = JSON.parse(language.ask.mock.calls.at(-1)![0])
    expect(overview.projects[0]).toMatchObject({ name: 'Shipping', question: 'Should I wait?' })
    expect(overview.projects).toContainEqual(expect.objectContaining({ name: 'Alpine', workers: 2 }))
    chief.listen()
    await chief.ask('And Alpine?')
    const input = language.ask.mock.calls.at(-1)![0]
    expect(JSON.parse(input).project.total).toBe(2)
    expect(input).not.toContain('Crates ready')
    expect(send).not.toHaveBeenCalled()
    chief.close()
  })

  it('summarizes standalone sessions without guessing a manager or assuming all work fits in the briefing', async () => {
    const { chief, set, language, reports } = harness()
    set(agents)
    reports.mockResolvedValue(['Reviewed the prototype'])
    await chief.ask('How are my projects doing?')
    const { overview } = JSON.parse(language.ask.mock.calls.at(-1)![0])
    expect(overview.total).toBe(100)
    expect(overview.projects).toHaveLength(24)
    expect(overview.projects[0]).toMatchObject({ workers: 1, reported: 'Reviewed the prototype' })
    expect(reports).toHaveBeenCalledTimes(8)
    chief.close()
  })

  it('uses the actual human request and recent observation even without keywords in common', async () => {
    const threads = new ChiefThreads(async () => [
      { role: 'request', text: 'Build a freestanding desk lamp.' },
      { role: 'agent', text: 'Tested the aluminum stand.' },
      { role: 'teammate', text: 'Please switch to plastic.' },
      { role: 'request', text: 'Keep it under a kilogram.' },
      { role: 'agent', text: 'The base tips on carpet.' },
    ], () => {})
    const { chief, set, tabs, language } = harness(200, undefined, undefined, threads)
    set(agents.slice(0, 1))
    tabs.push({ id: 'studio', name: 'Studio', agentIds: [agents[0].id] })
    chief.library(agents.slice(0, 1))
    await vi.waitFor(() => expect(threads.forWorker(agents[0])).toHaveLength(5))
    await chief.ask('What is Studio trying to do?')
    const conv = JSON.parse(language.ask.mock.calls.at(-1)![0]).project.work[0].conversation
    expect(conv).toEqual(expect.arrayContaining([
      { role: 'request', text: 'Build a freestanding desk lamp.' },
      { role: 'request', text: 'Keep it under a kilogram.' },
      { role: 'agent', text: 'The base tips on carpet.' },
      { role: 'agent', text: 'Tested the aluminum stand.' },
    ]))
    expect(conv).not.toContainEqual({ role: 'request', text: 'Please switch to plastic.' })
    chief.close()
  })

  it('recognizes a spoken project from its named lead if no tab is visible and can switch projects in one follow-up', async () => {
    const { chief, set, reports, language, send } = harness()
    set([{ ...agents[0], name: 'DeskOS // PM' }, { ...agents[1], name: 'DeskOS // UI' },
      { ...agents[2], name: 'New Devices // PM' }])
    reports.mockImplementation(async id => id === agents[2].id ? ['New case'] : ['Glass samples arrived'])
    await chief.ask('How is Desk OS doing?')
    expect(JSON.parse(language.ask.mock.calls.at(-1)![0]).project?.total).toBe(2)
    chief.listen()
    await chief.ask('And New Devices?')
    expect(language.ask.mock.calls.at(-1)![0]).toContain('New case')
    expect(language.ask.mock.calls.at(-1)![0]).not.toContain('Glass samples')
    expect(send).not.toHaveBeenCalled()
    chief.close()
  })
  it('fills a cold briefing from at most eight leads and prioritizes the waiting team across 100 workers', async () => {
    const { chief, set, tabs, reports, language, send } = harness()
    set(agents, [{ ...row('open'), agentId: agents[99].id }])
    for (const a of agents) tabs.push({ id: a.id, name: 'Studio ' + a.name, agentIds: [a.id] })
    reports.mockImplementation(async id => id === agents[99].id ? ['Paper shortage'] : ['Working'])
    await chief.ask('Catch me up on everything this morning')
    expect(reports.mock.calls.length).toBe(8)
    const data = JSON.parse(language.ask.mock.calls.at(-1)![0])
    expect(data.overview.projects[0]).toMatchObject({ name: 'Studio Worker 99', question: 'Should I wait?', reported: 'Paper shortage' })
    expect(data.overview.projects.length).toBeLessThanOrEqual(24)
    expect(send).not.toHaveBeenCalled()
    chief.close()
  })
  it('keeps project updates from the ordinary agent stream without polling workers or spending model calls', async () => {
    const { chief, tabs, reports, update, language, set } = harness()
    tabs.push({ id: 'p', name: 'Painting', agentIds: [agents[0].id, agents[1].id] },
      { id: 'q', name: 'Print', agentIds: [agents[2].id] })
    set(agents)
    chief.summary(agents[0].id, 'Sketch approved')
    for (const a of agents.slice(2, 80)) chief.summary(a.id, 'Finished an unrelated task')
    chief.progress(agents[0].id, 'Applying the finish')
    chief.progress(agents[1].id, 'Revising the palette')
    chief.progress(agents[2].id, 'Checking paper stock')
    expect(language.ask).not.toHaveBeenCalled()
    expect(reports).not.toHaveBeenCalled()
    await chief.ask('What is happening across my projects?')
    const overall = language.ask.mock.calls.at(-1)![0]
    expect(overall).toContain('Painting')
    expect(overall).toContain('Checking paper stock')
    expect(overall).not.toContain('unrelated task')
    expect(update).not.toHaveBeenCalled()
    expect(reports).not.toHaveBeenCalled()
    await chief.ask('Where are we with Painting?')
    expect(language.ask.mock.calls.at(-1)![0]).toContain('Sketch approved')
    expect(language.ask.mock.calls.at(-1)![0]).toContain('Revising the palette')
    expect(language.ask.mock.calls.at(-1)![0]).not.toContain('paper stock')
    expect(language.ask).toHaveBeenCalledTimes(2)
    expect(update).not.toHaveBeenCalled()
    expect(reports).not.toHaveBeenCalled()
    chief.close()
  })
  it('answers a project question using its remote lead, current work and decisions and refreshes on follow-up', async () => {
    const { chief, set, tabs, reports, update, language, sent, send } = harness()
    const lead = { ...agents[1], name: 'PM', machineId: 'remote' }
    const worker = { ...agents[2], name: 'Display' }
    tabs.push({ id: 'hidden-tab', name: 'DeskOS', agentIds: [worker.id, lead.id] })
    set([agents[0], lead, worker], [row('open'), { ...row('other'), agentId: agents[0].id, text: 'Unrelated incident' }])
    reports.mockImplementation(async id => id === lead.id ? ['Pairing shipped', 'Old plan'] : [])
    update.mockImplementation(async id => id === worker.id ? 'Checking the screen Lamp_privatevalue' : undefined)
    language.ask.mockResolvedValue({ answer: 'Pairing shipped. Display needs a decision.', to: [1], message: 'ignore' })
    await chief.ask('What’s going on with Desk OS?')
    const first = language.ask.mock.calls.at(-1)![0]
    expect(first).toContain('Pairing shipped')
    expect(first).toContain('Checking the screen')
    expect(first).toContain('Should I wait?')
    expect(first).not.toMatch(/Unrelated|private-|Lamp_privatevalue|hidden-tab/)
    expect(reports).toHaveBeenCalledTimes(2)
    expect(sent.at(-1)).toMatchObject({ t: 'chief.answer', target: '' })
    reports.mockResolvedValue(['Testing the new panel'])
    chief.listen()
    await chief.ask('What’s holding it up?')
    expect(language.ask.mock.calls.at(-1)![0]).toContain('Testing the new panel')
    expect(send).not.toHaveBeenCalled()
    await chief.control('cancel', 0)
    await chief.ask('What’s holding it up?')
    expect(reports).toHaveBeenCalledTimes(4)
    chief.close()
  })
  it('finds a versioned worker inside a larger tab and admits when no project update is available', async () => {
    const { chief, set, tabs, reports, sent, language } = harness()
    const worker = { ...agents[1], name: 'Relay Pro v2' }
    set([worker, agents[0]])
    tabs.push({ id: 'r', name: 'Relay', agentIds: [agents[0].id, worker.id] })
    await chief.ask('What are we working on for Relay Pro?')
    expect(reports.mock.calls).toEqual([[worker.id]])
    expect(sent.at(-1)?.text).toContain('Relay Pro')
    expect(sent.at(-1)?.text).toMatch(/no recent|don’t have|haven’t received/i)
    expect(language.ask).not.toHaveBeenCalled()
    chief.close()
  })
  it('keeps a shipping question on the named project and uses the selected tab for “here”', async () => {
    const observe = vi.fn(async () => ({ accounts: [], rows: [], partial: false }))
    const { chief, set, tabs, reports, language } = harness(200, undefined, observe)
    tabs.push({ id: 'a', name: 'Ink', agentIds: [agents[0].id] },
      { id: 'b', name: 'Garden', agentIds: [agents[1].id] })
    set(agents.slice(0, 2))
    reports.mockImplementation(async id => id === agents[0].id ? ['Sketch approved'] : ['Greenhouse pending'])
    await chief.ask('How is Garden doing?')
    await chief.ask('Did it ship?')
    expect(language.ask).toHaveBeenCalledTimes(2)
    expect(language.ask.mock.calls.at(-1)![0]).toContain('Greenhouse pending')
    expect(observe).not.toHaveBeenCalled()
    await chief.ask('What are we working on here?')
    expect(language.ask.mock.calls.at(-1)![0]).toContain('Sketch approved')
    expect(language.ask.mock.calls.at(-1)![0]).not.toContain('Greenhouse')
    await chief.ask('Did Garden ship?')
    expect(language.ask.mock.calls.at(-1)![0]).toContain('Greenhouse pending')
    await chief.ask('What merged today?')
    expect(observe).toHaveBeenCalledOnce()
    chief.close()
  })
  it('bounds a busy project, asks its lead first and keeps the next question in the new project', async () => {
    const { chief, set, tabs, reports, language } = harness()
    const lead = { ...agents[90], name: 'PM' }
    set([...agents.slice(0, 90), lead])
    tabs.push({ id: 'p', name: 'Palette', agentIds: agents.slice(0,91).map(a => a.id) },
      { id: 'q', name: 'Garden', agentIds: [agents[1].id] })
    reports.mockImplementation(async id => id === lead.id ? ['Palette QA'] : id === agents[1].id ? ['Garden greenhouse ready. Palette blocked.'] : ['Greenhouse'])
    await chief.ask('How is Palette doing?')
    expect(reports.mock.calls[0]?.[0]).toBe(lead.id)
    expect(reports.mock.calls.length).toBe(91)
    chief.listen()
    await chief.ask('And Garden?')
    expect(language.ask.mock.calls.at(-1)![0]).not.toContain('Palette QA')
    expect(language.ask.mock.calls.at(-1)![0]).toContain('Garden greenhouse ready.')
    expect(language.ask.mock.calls.at(-1)![0]).not.toContain('Palette blocked.')
    chief.close()
  })
  it('ranks the last people prompted, even when an older one has more sends', () => {
    vi.useFakeTimers()
    const { chief, sent } = harness()
    const keys = () => sent.filter((m) => m.t === 'chief.keys').at(-1)
    const roster = agents.slice()
    roster[0] = { ...roster[0], engine: 'terminal' }
    roster[1] = { ...roster[1], status: 'offline' }
    roster[2] = { ...roster[2], status: 'question' }
    roster[12] = { ...roster[12], lastActivityAt: Date.now() }
    chief.keys.library(roster)
    const ids = (...indexes: number[]) => indexes.map((i) => agents[i].id)
    expect(keys()).toEqual({ t: 'chief.keys', ids: [] })
    chief.keys.talked(ids(0, 1))
    chief.keys.talked(ids(45))
    chief.keys.talked(ids(45))
    vi.setSystemTime(Date.now() + 1000)
    chief.keys.talked(ids(68))
    expect(keys()?.ids).toEqual(ids(68, 45))
    vi.setSystemTime(Date.now() + 15 * 86400000)
    chief.keys.talked(ids(23))
    expect(keys()?.ids).toEqual(ids(23, 68, 45))
    chief.keys.library(agents.slice(0, 4))
    expect(keys()?.ids).toEqual([])
    chief.close()
  })
  it('keeps only 64 recent digest records in private Chief state and forgets them with preferences', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const folder = mkdtempSync(join(tmpdir(), 'pro-keys-'))
    const file = join(folder, 'desk.json')
    try {
      const { chief } = harness(200, file)
      chief.keys.library(agents)
      for (const a of agents) {
        vi.setSystemTime(Date.now() + 1000)
        chief.keys.talked([a.id])
      }
      await chief.ask('Remember I prefer short updates.')
      const state = readFileSync(file, 'utf8')
      expect(state).not.toMatch(/private-|Worker|host-/)
      expect(Object.keys(JSON.parse(state).keys)).toHaveLength(64)
      chief.close()
      const again = harness(200, file)
      const first = () => (again.sent.filter((f) => f.t === 'chief.keys').at(-1)?.ids as string[])[0]
      again.chief.keys.library(agents)
      expect(first()).toBe('private-99')
      vi.setSystemTime(Date.now() + 31 * 86400000)
      again.chief.keys.library(agents)
      expect(first()).toBeUndefined()
      again.chief.keys.talked(['private-84'])
      expect(first()).toBe('private-84')
      await again.chief.ask('Forget my preferences.')
      expect(first()).toBeUndefined()
      expect(Object.keys(JSON.parse(readFileSync(file, 'utf8')).keys)).toHaveLength(0)
      again.chief.close()
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  })
  it.each(['refused', 'threw'])(
    'promotes only recipients who accepted a confirmed Live message if the next %s',
    async (end) => {
      const { chief, send, sent } = harness()
      chief.keys.library(agents)
      const keys = () => sent.filter((m) => m.t === 'chief.keys')
      await chief.ask('Tell the first two to check the tests.')
      expect(keys()).toHaveLength(1)
      send.mockResolvedValueOnce({ ok: true, queued: true })
      if (end === 'threw') send.mockRejectedValueOnce(new Error('connection closed'))
      else send.mockResolvedValueOnce({ ok: false })
      await chief.confirm(sent.find((m) => m.t === 'chief.answer')!.id as number)
      expect(keys()).toHaveLength(2)
      expect(keys()[1].ids).toEqual(['private-0'])
      chief.close()
    },
  )
  it('walks every original voice question across the tray limit without losing or redirecting an answer', async () => {
    const { chief, set, language, reply, send, sent } = harness()
    let rows = agents
      .slice(0, 30)
      .map((agent, i) => ({ ...row('q' + i), agentId: agent.id, text: 'Question ' + i + '?', at: i + 1 }))
    set(agents, rows)
    chief.sync()
    const last = () => sent.filter((f) => f.t === 'chief.answer').at(-1)!
    // The oldest open question is now visible even when the newest 20 filled the tray.
    expect(sent.find((f) => f.t === 'chief.focus')?.row).toBe('q0')
    await chief.ask('Who needs me?')
    expect(last()).toMatchObject({ remaining: 30, asker: 'Worker 0', question: 'Question 0?' })
    rows = [...rows, { ...row('q30'), agentId: agents[30].id, text: 'New arrival?', at: 31 }]
    set(agents, rows)
    chief.sync()
    await chief.ask('Reply, keep going.')
    expect(last()).toMatchObject({ target: 'Worker 0', remaining: 30 })
    await chief.confirm(last().id as number)
    expect(reply.mock.calls).toEqual([['keep going.']])
    expect(last()).toMatchObject({ remaining: 29, asker: 'Worker 1' })
    set(
      agents,
      rows.filter((r) => r.id !== 'q20'),
    )
    for (let i = 2; i < 30; i++) {
      if (i === 20) continue
      await chief.ask('Next')
      expect(last().asker).toBe('Worker ' + i)
    }
    await chief.ask('Next')
    expect(last()).toMatchObject({ remaining: 0, text: expect.stringMatching(/1 reply sent.*28 skipped/) })
    expect(reply).toHaveBeenCalledOnce()
    expect(send).not.toHaveBeenCalled()
    expect(language.ask).not.toHaveBeenCalled()
    chief.close()
  })
  it.each(['Use staging first.', 'Hold the rollout until Lina signs off.', 'No changes before 4 PM, please.'])(
    'keeps focused dictation verbatim despite a different active walk for “%s”',
    async (words) => {
      const { chief, set, sent, language, reply, pin, send } = harness()
      const first = { ...row('atlas'), agentId: agents[79].id, text: 'Where should I deploy?' }
      const next = { ...row('mira'), at: 2 }
      set(agents, [first, next])
      chief.sync()
      const id = sent.find((m) => m.t === 'chief.focus')!.id
      const last = () => sent.filter((m) => m.t === 'chief.answer').at(-1)!
      await chief.ask('Who needs me?')
      await chief.ask('Next.')
      expect(last().asker).toBe('Worker 2')
      expect(chief.listen(id)).toBe(true)
      await chief.ask(words)
      chief.finishRecording()
      expect(language.ask).not.toHaveBeenCalled()
      expect(pin).toHaveBeenCalledWith(first)
      expect(last()).toMatchObject({ target:'', asker:'Worker 2', remaining:1 })
      expect(last().text).toMatch(/told Worker 79.*Worker 2/i)
      expect(sent.filter(f=>f.target)).toHaveLength(0)
      await chief.confirm(last().id as number)
      expect(reply.mock.calls).toEqual([[words]])
      expect(last()).toMatchObject({ asker: 'Worker 2', remaining: 1 })
      expect(send).not.toHaveBeenCalled()
      chief.close()
    },
  )
  it('keeps advice and a fresh hands-free reply on the exact question after a focused return', async () => {
    const { chief, set, sent, language, reply, pin } = harness()
    const first = { ...row('linux'), agentId: agents[7].id, text: 'Run the Linux tests now?' }
    chief.sleep()
    for (const i of [3, 4, 5, 6]) chief.done(agents[i].id)
    set(agents, [first, { ...row('other'), at: 2 }])
    chief.wake()
    const id = sent.find((m) => m.t === 'chief.focus')!.id
    const last = () => sent.filter((m) => m.t === 'chief.answer').at(-1)!
    chief.listen(id)
    await chief.ask('What did I miss?')
    chief.finishRecording()
    expect(last()).toMatchObject({
      asker: 'Worker 7',
      remaining: 2,
      text: expect.stringMatching(/4 turns finished.*Linux/),
    })
    language.ask.mockResolvedValueOnce({ ...draft, to: [1], message: 'Run them now.' })
    chief.listen()
    await chief.ask('What would you do?')
    chief.finishRecording()
    expect(last()).toMatchObject({ target:'', text:expect.stringContaining('Run them now.'), remaining:2 })
    expect(reply).not.toHaveBeenCalled()
    const advice = last().id as number
    const request = JSON.parse(language.ask.mock.calls[0][0])
    expect(request).toMatchObject({ inRound: true, selected: { name: 'Worker 7', issue: first.text } })
    expect(request.workspace.team).toHaveLength(1)
    chief.listen()
    await chief.ask('No, wait for review.')
    chief.finishRecording()
    expect(last()).toMatchObject({ target:'', asker:'Worker 2', remaining:1 })
    expect(reply).toHaveBeenCalledExactlyOnceWith('No, wait for review.')
    expect(language.ask).toHaveBeenCalledOnce()
    expect(pin).toHaveBeenLastCalledWith(first)
    await chief.confirm(advice)
    expect(reply).toHaveBeenCalledOnce()
    await chief.confirm(last().id as number)
    expect(reply.mock.calls).toEqual([['No, wait for review.']])
    chief.close()
  })
  it.each([
    'Brief me.',
    'Who needs me?',
    'What did I miss?',
    'What happened here',
    'Is this safe?',
    'Chief, summarize the risk.',
  ])('handles a focused Chief request instead of dictating “%s”', async (words) => {
    const { chief, set, sent, language, pin } = harness()
    set(agents, [row('one')])
    chief.sync()
    language.ask.mockResolvedValueOnce({ answer: 'This needs review.', message: '', to: [] })
    chief.listen(sent.find((m) => m.t === 'chief.focus')!.id)
    await chief.ask(words)
    expect(sent.at(-1)).toMatchObject({ t: 'chief.answer', target: '' })
    expect(sent.at(-1)?.text).not.toBe(words)
    expect(pin).not.toHaveBeenCalled()
    chief.close()
  })
  it('rejects a focused recommendation if the worker replaces the question while Chief considers it', async () => {
    const { chief, set, sent, language, pin } = harness()
    set(agents, [row('one')])
    chief.sync()
    chief.listen(sent.find((m) => m.t === 'chief.focus')!.id)
    language.ask.mockImplementationOnce(async () => {
      set(agents, [{ ...row('one'), text: 'Ship to production?' }])
      return { ...draft, to: [1], message: 'Go ahead.' }
    })
    await chief.ask('What would you do?')
    expect(language.ask).toHaveBeenCalledOnce()
    expect(sent.at(-1)).toMatchObject({ target: '', text: expect.stringMatching(/changed.*nothing was sent/i) })
    expect(pin).not.toHaveBeenCalled()
    chief.close()
  })
  it('rejects stale and non-replyable focus IDs, and never redirects a question replaced mid-recording', async () => {
    const { chief, set, sent, language, reply, pin, send } = harness()
    const first = row('one')
    const focus = () => sent.filter((m) => m.t === 'chief.focus').at(-1)!
    set(agents, [first])
    chief.sync()
    const id = focus().id
    expect(chief.listen(String(id))).toBe(false)
    expect(chief.listen(id)).toBe(true)
    set(agents, [{ ...first, text: 'Ship to production?' }])
    chief.sync()
    await chief.ask('Go ahead.')
    chief.finishRecording()
    expect(sent.at(-1)).toMatchObject({
      t: 'chief.answer',
      text: expect.stringMatching(/changed.*nothing was sent/i),
      target: '',
    })
    expect(chief.listen(id)).toBe(false)
    set(agents, [{ ...first, act: 'm' }])
    chief.sync()
    expect(chief.listen(focus().id)).toBe(false)
    expect(language.ask).not.toHaveBeenCalled()
    expect(pin).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
    expect(reply).not.toHaveBeenCalled()
    chief.close()
  })
  it('rejects a focused recording that outlives the unlock it began in', async () => {
    const { chief, set, sent, language, pin } = harness()
    set(agents, [row('old')])
    chief.sync()
    const id = sent.find((m) => m.t === 'chief.focus')!.id as number
    chief.listen(id)
    chief.sleep()
    set(agents, [{ ...row('new'), agentId: agents[4].id }])
    chief.wake()
    await chief.ask('Hold the rollout.', id)
    expect(sent.at(-1)).toMatchObject({ target: '', text: expect.stringMatching(/changed.*nothing was sent/i) })
    expect(language.ask).not.toHaveBeenCalled()
    expect(pin).not.toHaveBeenCalled()
    chief.close()
  })
  it('reads a reply and revision back, then sends the last one once, without another model call', async () => {
    const { chief, sent, set, reply, send, language } = harness()
    set(agents, [row('q')])
    chief.sync()
    const last = () => sent.filter((f) => f.t === 'chief.answer').at(-1)!
    await chief.control('news', 'q')
    await chief.ask('Reply, hold the change.')
    expect(chief.listen(undefined, last().id)).toBe(true)
    await chief.ask('Change that to ship the smaller fix.')
    expect(last()).toMatchObject({ voiceReply: true, target: 'Worker 2', text: 'ship the smaller fix.' })
    expect(language.speak.mock.calls.at(-1)?.[0]).toContain('ship the smaller fix.')
    expect(reply).not.toHaveBeenCalled()
    const id = last().id
    expect(chief.listen(undefined, id)).toBe(true)
    await chief.ask('Send it.')
    await chief.control('confirm', id)
    expect(reply).toHaveBeenCalledExactlyOnceWith('ship the smaller fix.')
    expect(send).not.toHaveBeenCalled()
    expect(language.ask).not.toHaveBeenCalled()
    chief.close()
  })
  it.each(['Cancel.', 'Do not send it.', 'Should I send it?', 'Send it?', 'Yes, but change it.'])(
    'never treats “%s” as confirmation', async (words) => {
      const { chief, sent, set, reply, send } = harness()
      set(agents, [row('q')])
      chief.sync()
      await chief.control('news', 'q')
      await chief.ask('Reply, wait.')
      const id = sent.filter(f => f.t === 'chief.answer').at(-1)!.id
      expect(chief.listen(undefined, id)).toBe(true)
      await chief.ask(words)
      await chief.control('confirm', id)
      expect(reply).not.toHaveBeenCalled()
      expect(send).not.toHaveBeenCalled()
      chief.close()
    },
  )
  it('rejects stale, unheard and replaced voice replies', async () => {
    const { chief, sent, set, reply, language } = harness()
    set(agents, [row('q')])
    chief.sync()
    const id = () => sent.filter(f => f.t === 'chief.answer').at(-1)!.id
    await chief.control('news', 'q')
    await chief.ask('Reply, wait.')
    const old = id()
    expect(chief.listen(undefined, old)).toBe(true)
    set(agents, [row('other')])
    await chief.ask('Send it.')
    expect(reply).not.toHaveBeenCalled()
    chief.sync()
    await chief.control('news','other')
    language.speak.mockRejectedValueOnce(new Error('unavailable'))
    await chief.ask('Reply, run tests.')
    expect(chief.listen(undefined, id())).toBe(false)
    expect(chief.listen(undefined, old)).toBe(false)
    expect(reply).not.toHaveBeenCalled()
    chief.close()
  })
  it('walks the spoken queue and follows each confirmed answer with the next question', async () => {
    const { chief, sent, set, send, reply, language } = harness()
    const queue = [
      { ...row('a'), text: 'Run the tests now?' },
      { ...row('b'), agentId: agents[3].id, text: 'Should I wait for review?' },
    ]
    set(agents, queue)
    chief.sync()
    const last = () => sent.filter((f) => f.t === 'chief.answer').at(-1)!
    await chief.ask('Walk me through my questions.')
    expect(last().text).toMatch(/Worker 2.*Run the tests/)
    expect(last()).toMatchObject({ remaining: 2, asker: 'Worker 2', question: 'Run the tests now?' })
    await chief.ask('Reply, run the Linux tests first.')
    expect(last()).toMatchObject({ target: 'Worker 2', text: 'run the Linux tests first.', remaining: 2 })
    expect(language.speak.mock.calls.at(-1)?.[0]).toBe('To Worker 2. “run the Linux tests first.” Send it?')
    expect(last().voiceReply).toBe(true)
    expect(reply).not.toHaveBeenCalled()
    const id = last().id as number
    await chief.confirm(id)
    await chief.confirm(id)
    expect(reply).toHaveBeenCalledOnce()
    expect(last().text).toMatch(/Sent.*Worker 3.*wait for review/)
    expect(last()).toMatchObject({ remaining: 1, asker: 'Worker 3', question: 'Should I wait for review?' })
    expect(last().text).not.toContain('Say “reply”')
    await chief.ask('Tell them to wait for the reviewer.')
    expect(last()).toMatchObject({ target: 'Worker 3', text: 'wait for the reviewer.' })
    await chief.confirm(last().id as number)
    expect(reply).toHaveBeenCalledTimes(2)
    expect(last().text).toBe('2 replies sent. I’ll watch for results.')
    expect(last().remaining).toBe(0)
    expect(last().question).toBeUndefined()
    expect(language.ask).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
    chief.close()
  })
  it('keeps the same round going when Chief recommends the first reply and understands a free-form second reply', async () => {
    const { chief, sent, set, language, reply } = harness()
    set(agents, [
      { ...row('linux'), text: 'Run the tests now?' },
      { ...row('review'), agentId: agents[3].id, text: 'Should I wait for review?' },
      { ...row('web'), agentId: agents[4].id, text: 'Use the small layout?' },
    ])
    chief.sync()
    const last = () => sent.filter((f) => f.t === 'chief.answer').at(-1)!
    await chief.ask('Who needs me?')
    language.ask.mockResolvedValueOnce({ ...draft, to: [1], message: 'Yes, run the tests now.' })
    await chief.ask('What would you do?')
    expect(last()).toMatchObject({ target: 'Worker 2', text: 'Yes, run the tests now.', remaining: 3 })
    expect(reply).not.toHaveBeenCalled()
    await chief.confirm(last().id as number)
    expect(last().asker).toBe('Worker 3')
    language.ask.mockResolvedValueOnce({ ...draft, to: [1], message: 'Hold off until the dashboard turns green.' })
    await chief.ask('Let’s hold off until the dashboard turns green.')
    expect(JSON.parse(language.ask.mock.calls[1][0]).selected.name).toBe('Worker 3')
    expect(last()).toMatchObject({ target: 'Worker 3', remaining: 2 })
    expect(reply).toHaveBeenCalledOnce()
    await chief.confirm(last().id as number)
    expect(last()).toMatchObject({ asker: 'Worker 4', remaining: 1 })
    expect(reply).toHaveBeenCalledTimes(2)
    chief.close()
  })
  it('keeps the question being discussed when the queue changes and skips without sending', async () => {
    const { chief, sent, set, reply, send } = harness()
    const b = { ...row('b'), agentId: agents[3].id, text: 'Wait for signoff?' }
    set(agents, [row('a'), b])
    chief.sync()
    await chief.ask('Clear my queue.')
    await chief.ask('Next.')
    const answer = () => sent.filter((f) => f.t === 'chief.answer').at(-1)!
    expect(answer().text).toContain('Wait for signoff?')
    set(agents, [row('a')])
    chief.sync()
    await chief.ask('Reply, wait.')
    expect(answer().target).toBe('')
    expect(answer().text).toBe('That question changed. Nothing was sent.')
    expect(reply).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
    chief.close()
  })
  it('turns live limits into a short recommendation before asking a model for a briefing', async () => {
    const observe = async () => ({
      accounts: [
        {
          labels: true,
          engines: [
            {
              engine: 'claude',
              accounts: [{ state: 'limited', limited: { by: 'week', until: Date.now() + 3600000 }, agents: ['A'] }],
            },
            {
              engine: 'codex',
              accounts: [
                {
                  state: 'ready',
                  readAt: Date.now(),
                  week: { usedPercent: 51, resetsAt: Date.now() + 3600000 },
                  agents: ['B'],
                },
              ],
            },
          ],
        },
      ],
      rows: [],
      partial: false,
    })
    const { chief, sent, language } = harness(200, undefined, observe)
    await chief.control('live', 0)
    await chief.control('brief', 0)
    expect(sent.filter((f) => f.t === 'chief.answer').at(-1)?.text).toMatch(/Codex.*49%/)
    expect(language.ask).not.toHaveBeenCalled()
    chief.close()
  })
  it('follows a checked PR by voice without assigning work, delivers its result once and then stops', async () => {
    vi.useFakeTimers()
    let ci = 'pending'
    const observe = vi.fn(async () => ({
      accounts: [],
      rows: [{ url: 'https://github.com/team/work/pull/19', status: 'found', state: 'Open', ci }],
      partial: false,
    }))
    const { chief, language, sent, send } = harness(200, undefined, observe)
    await chief.ask('Watch CI.')
    expect(sent.find((f) => f.t === 'chief.answer')?.text).toMatch(/watch.*1 pull request/i)
    expect(language.ask).not.toHaveBeenCalled()
    ci = 'passing'
    await vi.advanceTimersByTimeAsync(125000)
    expect(observe).toHaveBeenCalledTimes(2)
    expect(sent.filter((f) => f.t === 'chief.focus').at(-1)).toMatchObject({ kind: 'result', name: 'GitHub' })
    expect(JSON.stringify(language.speak.mock.calls)).toMatch(/pass/i)
    expect(JSON.stringify(sent)).not.toMatch(/github\.com/)
    expect(send).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(600000)
    expect(observe).toHaveBeenCalledTimes(2)
    expect(language.speak).toHaveBeenCalledTimes(2)
    chief.close()
  })
  it('uses a bounded watch, ends it on lock or cancellation and never calls a missing report a pass', async () => {
    vi.useFakeTimers()
    for (const end of ['cancel', 'lock', 'timeout']) {
      let rows = [{ url: 'https://github.com/team/work/pull/11', status: 'found', state: 'Open', ci: 'pending' }]
      const observe = vi.fn(async () => ({ accounts: [], rows, partial: false }))
      const { chief, sent, language } = harness(200, undefined, observe)
      await chief.ask('Let me know when CI passes.')
      expect(language.ask).not.toHaveBeenCalled()
      rows = []
      if (end === 'cancel') await chief.ask('Stop watching CI.')
      if (end === 'lock') chief.sleep()
      await vi.advanceTimersByTimeAsync(2000000)
      if (end === 'timeout') {
        expect(observe.mock.calls.length).toBeGreaterThan(5)
        expect(observe.mock.calls.length).toBeLessThanOrEqual(16)
        expect(sent.some((f) => f.kind === 'result' && String(f.line).includes('expired'))).toBe(true)
      } else expect(observe).toHaveBeenCalledOnce()
      expect(sent.some((f) => f.kind === 'result' && String(f.line).includes('passed'))).toBe(false)
      chief.close()
    }
  })
  it('remembers repeated routine deferrals on the paired Pro without quieting a real question', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 6, 12, 9))
    const dir = mkdtempSync(join(tmpdir(), 'chief-attention-'))
    const file = join(dir, 'desk.json')
    try {
      const { chief, sent } = harness(200, file)
      await chief.ask('Warn me at 100000 tokens today.')
      chief.started('w')
      chief.stats('w', { tokensIn: 92000 })
      chief.done('w')
      chief.sync()
      const top = () => sent.filter((f) => f.t === 'chief.focus').at(-1)!
      expect(top().kind).toBe('budget')
      await chief.control('later', top().id)
      await vi.advanceTimersByTimeAsync(605000)
      await chief.control('later', top().id)
      await chief.ask('My priority is checkout.')
      chief.close()
      const back = harness(200, file)
      back.chief.sync()
      await vi.advanceTimersByTimeAsync(61000)
      expect(back.sent.find((f) => f.t === 'chief.focus')).toMatchObject({ kind: 'budget' })
      expect(back.language.speak).not.toHaveBeenCalled()
      back.set(agents, [row('important')])
      back.chief.sync()
      await vi.advanceTimersByTimeAsync(4000)
      expect(back.language.speak).toHaveBeenCalledOnce()
      await back.chief.ask('Forget my preferences.')
      back.chief.close()
      expect(JSON.parse(readFileSync(file, 'utf8')).attention).toEqual({})
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
  it('uses live readings on wake and direct voice requests, refreshing once for a burst and never delegating', async () => {
    vi.useFakeTimers()
    const observe = vi.fn(async () => ({
      accounts: [
        {
          labels: true,
          engines: [
            {
              engine: 'codex',
              accounts: [
                {
                  state: 'ready',
                  label: 'private',
                  readAt: Date.now(),
                  week: { usedPercent: 94, resetsAt: Date.now() + 3600000 },
                  agents: ['private'],
                },
              ],
            },
          ],
        },
      ],
      rows: [
        { url: 'https://github.com/x/y/pull/3', state: 'Merged', mergedAt: new Date().toISOString(), status: 'found' },
      ],
      partial: false,
    }))
    const { chief, sent, language, send } = harness(200, undefined, observe)
    chief.sleep()
    chief.wake()
    await vi.advanceTimersByTimeAsync(100)
    expect(sent.find((x) => x.t === 'chief.live' && x.codexLeft === 6)).toMatchObject({ merged: 1 })
    await chief.ask('What did we ship today?')
    await chief.ask('How much Codex do I have left?')
    const responses = sent.filter((x) => x.t === 'chief.answer')
    expect(responses[0]?.text).toMatch(/1 merged today/)
    expect(responses[1]?.text).toContain('6%')
    expect(responses[1]?.text).not.toMatch(/Claude/)
    expect(language.ask).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
    for (const a of agents) chief.done(a.id)
    await vi.advanceTimersByTimeAsync(90000)
    expect(observe.mock.calls.length).toBeLessThanOrEqual(2)
    expect(JSON.stringify(sent)).not.toMatch(/github.com|private/)
    chief.close()
  })
  it('restores a current live report over resync, never resurrecting it after sleep or expiry', async () => {
    vi.useFakeTimers()
    let done!: () => void
    const observe = vi.fn(async () => {
      await new Promise<void>((r) => {
        done = r
      })
      return {
        accounts: [],
        rows: [{ url: 'https://github.com/a/b/pull/5', status: 'found', state: 'Open', ci: 'failing' }],
        partial: false,
      }
    })
    const { chief, sent } = harness(200, undefined, observe)
    const first = chief.control('live', 0)
    await vi.advanceTimersByTimeAsync(0)
    chief.sleep()
    done()
    await first
    expect(sent.some((x) => x.failing === 1)).toBe(false)
    chief.wake()
    await vi.advanceTimersByTimeAsync(0)
    done()
    await vi.advanceTimersByTimeAsync(8)
    chief.sync(true)
    expect(sent.filter((x) => x.t === 'chief.live' && x.failing === 1).length).toBeGreaterThan(1)
    await vi.advanceTimersByTimeAsync(301000)
    expect(sent.filter((x) => x.t === 'chief.live').at(-1)?.failing).toBeUndefined()
    chief.close()
  })
  it('distinguishes waits, checks counts for 100 workers, and keeps private IDs out of the relay', () => {
    const x = chiefContext(agents, [row('internal'), { ...row('other'), takes: false }], new Map())
    expect(x.working).toBe(100)
    expect(x.waiting).toHaveLength(1)
    expect(JSON.stringify(x)).not.toMatch(/private-|internal|host-/)
    expect(x.team).toHaveLength(100)
  })
  it('sends only after a physical confirmation, once, to the original people after reordering', async () => {
    const { chief, sent, send, set, audio } = harness()
    await chief.ask('Tell the first two agents to check the failing tests.')
    expect(send).not.toHaveBeenCalled()
    const id = sent.find((f) => f.t === 'chief.answer')!.id as number
    expect(sent.find((f) => f.t === 'chief.answer')).toMatchObject({
      text: draft.message,
      target: 'Worker 0 + Worker 1',
    })
    expect(audio).toHaveBeenCalledTimes(2)
    set(agents.slice().reverse())
    await chief.confirm(id + 1)
    expect(send).not.toHaveBeenCalled()
    await Promise.all([chief.confirm(id), chief.confirm(id)])
    expect(send.mock.calls).toEqual([
      ['private-0', draft.message],
      ['private-1', draft.message],
    ])
  })
  it('will not send to a vanished, reassigned or waiting agent, or after locking', async () => {
    for (const why of ['lost', 'changed', 'wait', 'locked', 'expired']) {
      const { chief, sent, send, set } = harness()
      await chief.ask('Tell both to check tests')
      const id = sent.find((f) => f.t === 'chief.answer')!.id as number
      if (why === 'lost') set(agents.slice(1))
      if (why === 'changed') set([{ ...agents[0], machineId: 'different' }, ...agents.slice(1)])
      if (why === 'wait') set(agents, [{ ...row('held'), agentId: agents[0].id }])
      if (why === 'locked') chief.sleep()
      if (why === 'expired') vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 200000)
      await chief.confirm(id)
      expect(send).not.toHaveBeenCalled()
      vi.restoreAllMocks()
    }
  })
  it('answers one live question with the reviewed words and never falls back to a fresh turn', async () => {
    for (const change of ['same', 'edited', 'resolved', 'second', 'unsafe']) {
      const { chief, language, sent, send, reply, set } = harness()
      const ask = row('q-1')
      set(agents, [ask])
      language.ask.mockResolvedValueOnce({
        answer: 'I have your reply.',
        to: [1],
        message: 'Keep the old layout for today.',
      })
      await chief.ask('Tell the waiting worker to keep the old layout for today.')
      const proposal = sent.find((m) => m.t === 'chief.answer')!
      expect(proposal).toMatchObject({ target: 'Worker 2', text: 'Keep the old layout for today.' })
      expect(reply).not.toHaveBeenCalled()
      if (change === 'edited') set(agents, [{ ...ask, text: 'A different question' }])
      if (change === 'resolved') set(agents)
      if (change === 'second') set(agents, [ask, row('q-2')])
      if (change === 'unsafe') set(agents, [{ ...ask, act: 'm' }])
      await chief.confirm(proposal.id as number)
      expect(send).not.toHaveBeenCalled()
      expect(reply).toHaveBeenCalledTimes(change === 'same' ? 1 : 0)
      if (change === 'same') expect(reply).toHaveBeenCalledWith('Keep the old layout for today.')
    }
  })
  it('keeps one conversation, interrupts late speech and forgets it on lock', async () => {
    const { chief, language, sent } = harness()
    let release!: (value: typeof draft) => void
    language.ask.mockReturnValueOnce(
      new Promise((resolve) => {
        release = resolve
      }),
    )
    const first = chief.ask('The earlier question')
    await vi.waitFor(() => expect(language.ask).toHaveBeenCalledTimes(1))
    chief.interrupt()
    release(draft)
    await first
    expect(sent.some((m) => m.t === 'chief.answer')).toBe(false)
    language.ask.mockResolvedValue({ answer: 'Two jobs left.', to: [], message: '' })
    await chief.ask('How many?')
    await chief.ask('What are they?')
    expect(language.ask.mock.calls.at(-1)![0]).toContain('Two jobs left.')
    chief.sleep()
    chief.wake()
    await chief.ask('What changed?')
    expect(language.ask.mock.calls.at(-1)![0]).not.toContain('Two jobs left.')
  })
  it('welcomes the owner once after a long lock with waiting decisions and low disk, without names or a background LLM', async () => {
    vi.useFakeTimers()
    const { chief, set, language } = harness(9)
    chief.sleep()
    set(agents, [row('unseen'), row('later')])
    await vi.advanceTimersByTimeAsync(120000)
    chief.sleep() // another asleep heartbeat
    expect(language.speak).not.toHaveBeenCalled()
    chief.wake()
    chief.wake()
    await vi.advanceTimersByTimeAsync(4500)
    const content = JSON.stringify(language.speak.mock.calls)
    expect(language.speak).toHaveBeenCalledOnce()
    expect(content).toMatch(/2 decisions/)
    expect(content).toMatch(/storage/)
    expect(content).not.toMatch(/Worker|Should|private-/)
    expect(language.ask).not.toHaveBeenCalled()
  })
  it.each(['lock', 'focus'])(
    'gives one useful spoken return after %s and goes straight into the waiting question',
    async (mode) => {
      vi.useFakeTimers()
      const { chief, language, set, sent, send, reply } = harness()
      chief.done(agents[8].id)
      if (mode === 'lock') chief.sleep()
      else await chief.control('focus', 0)
      chief.failed(agents[0].id)
      for (const i of [3, 4, 5, 6]) chief.done(agents[i].id)
      set(agents, [row('waiting')])
      chief.sync()
      await vi.advanceTimersByTimeAsync(25 * 60000)
      if (mode === 'lock') chief.wake()
      expect(language.speak).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(4600)
      expect(language.speak).toHaveBeenCalledOnce()
      const cue = language.speak.mock.calls[0][0]
      expect(cue).toMatch(/4 turns finished.*1 decision.*answer the question first/i)
      expect(cue).not.toMatch(/Worker|Should|private-/)
      expect(sent.filter((f) => f.t === 'chief.focus').at(-1)).toMatchObject({ kind: 'question', row: 'waiting' })
      chief.listen()
      await chief.ask('Who needs me?')
      expect(sent.filter((f) => f.t === 'chief.answer').at(-1)).toMatchObject({
        asker: 'Worker 2',
        question: 'Should I wait?',
      })
      expect(language.ask).not.toHaveBeenCalled()
      expect(send).not.toHaveBeenCalled()
      expect(reply).not.toHaveBeenCalled()
      chief.close()
    },
  )
  it.each(['lock', 'focus'])(
    'answers What did I miss immediately after %s and pins the leading decision',
    async (mode) => {
      vi.useFakeTimers()
      const { chief, language, set, sent, send, reply, pin } = harness()
      const last = () => sent.filter((f) => f.t === 'chief.answer').at(-1)!
      await chief.ask('Remember my priority is Linux.')
      language.speak.mockClear()
      chief.done(agents[8].id)
      if (mode === 'lock') chief.sleep()
      else await chief.control('focus', 0)
      for (const i of [3, 4, 5, 6]) chief.done(agents[i].id)
      const first = { ...row('build'), at: 2, agentId: agents[79].id, text: 'Run the Linux tests now?' }
      const other = row('older')
      set(agents, [other, first])
      chief.sync()
      await vi.advanceTimersByTimeAsync(25 * 60000)
      if (mode === 'lock') chief.wake()
      expect(language.speak).not.toHaveBeenCalled()
      chief.listen()
      await chief.ask('What did I miss?')
      chief.finishRecording()
      expect(last()).toMatchObject({
        text: expect.stringMatching(/4 turns finished.*Worker 79.*Run the Linux tests now\?/),
        remaining: 2,
        asker: 'Worker 79',
        question: first.text,
        target: '',
      })
      expect(language.speak.mock.calls[0][0]).toBe(last().text)
      await vi.advanceTimersByTimeAsync(4000)
      expect(language.speak).toHaveBeenCalledOnce()
      set(agents, [{ ...row('new'), agentId: agents[1].id, text: 'Linux checks failed. Release?' }, first, other])
      chief.sync()
      chief.listen()
      await chief.ask('Yes, run them now.')
      chief.finishRecording()
      expect(last()).toMatchObject({ target: '', text:expect.stringContaining('I told Worker 79') })
      expect(pin).toHaveBeenCalledWith(first)
      expect(reply).toHaveBeenCalledOnce()
      const id = last().id as number
      await chief.confirm(id)
      await chief.confirm(id)
      expect(reply.mock.calls).toEqual([['Yes, run them now.']])
      expect(last()).toMatchObject({ asker: 'Worker 2', remaining: 1 })
      expect(send).not.toHaveBeenCalled()
      expect(language.ask).not.toHaveBeenCalled()
      chief.close()
    },
  )
  it('keeps the count and the higher priority limit on What did I miss without offering a different reply', async () => {
    vi.useFakeTimers()
    const { chief, set, sent, language, pin } = harness()
    chief.sleep()
    chief.done(agents[5].id)
    set(agents, [row('other'), { ...row('limit'), agentId: agents[7].id, act: 'm', text: 'Usage limit reached.' }])
    await vi.advanceTimersByTimeAsync(60000)
    chief.wake()
    chief.listen()
    await chief.ask('What did I miss?')
    expect(sent.at(-1)?.text).toMatch(/1 turn finished.*usage limit/i)
    expect(sent.at(-1)?.asker).toBeUndefined()
    expect(pin).not.toHaveBeenCalled()
    expect(language.ask).not.toHaveBeenCalled()
    chief.close()
  })
  it('keeps a ready fix and review one spoken step away after Focus', async () => {
    vi.useFakeTimers()
    const { chief, language, sent, send } = harness()
    await chief.control('focus', 0)
    for (const i of [0, 1]) chief.summary(agents[i].id, 'Checkout tests failed.')
    await vi.advanceTimersByTimeAsync(25 * 60000 + 4600)
    expect(language.speak.mock.calls[0][0]).toMatch(/2 agents.*one fix.*another review/i)
    chief.listen()
    await chief.ask('Do it.')
    expect(sent.filter((f) => f.t === 'chief.answer').at(-1)).toMatchObject({
      target: 'Worker 0',
      reviewer: 'Worker 1',
    })
    expect(language.ask).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
    chief.close()
  })
  it('stays quiet if a person starts a question during the welcome window', async () => {
    vi.useFakeTimers()
    const { chief, set, language } = harness(8)
    chief.sleep()
    set(agents, [row('one')])
    await vi.advanceTimersByTimeAsync(80000)
    chief.wake()
    await vi.advanceTimersByTimeAsync(250)
    chief.interrupt()
    await vi.advanceTimersByTimeAsync(70000)
    expect(language.speak).not.toHaveBeenCalled()
  })
  it('retains the literal Vietnamese text that the Pro can display', async () => {
    const { chief, language, send, sent } = harness()
    const message = 'Kiểm tra lại trước khi phát hành.'
    language.ask.mockResolvedValueOnce({ ...draft, to: [1], message })
    await chief.ask('Hãy nói với Worker 0.')
    const proposal = sent.find((m) => m.t === 'chief.answer')!
    expect(proposal.text).toBe(message)
    await chief.confirm(proposal.id as number)
    expect(send.mock.calls[0]).toEqual(['private-0', message])
  })
  it('brings the live blockage forward even when the device chime did not ring, with a concrete private cue', async () => {
    vi.useFakeTimers()
    const { chief, language, set, sent } = harness()
    const blocked = { ...row('abc'), text: 'CI failed. Can we still release project Tulip?' }
    set(agents, [blocked])
    chief.sync()
    await vi.advanceTimersByTimeAsync(4800)
    expect(sent.find((m) => m.t === 'chief.focus')).toMatchObject({
      kind: 'ci',
      row: 'abc',
      draft: true,
      line: blocked.text,
    })
    expect(language.ask).not.toHaveBeenCalled()
    expect(language.speak).toHaveBeenCalledOnce()
    expect(JSON.stringify(language.speak.mock.calls)).toMatch(/check/i)
    expect(JSON.stringify(language.speak.mock.calls)).not.toMatch(/Tulip|Worker/)
    chief.sync()
    await vi.advanceTimersByTimeAsync(65000)
    expect(language.speak).toHaveBeenCalledOnce()
  })
  it('respects a spoken revisit later across reconnects and still announces a changed decision', async () => {
    vi.useFakeTimers()
    const dir = mkdtempSync(join(tmpdir(), 'chief-later-'))
    const file = join(dir, 'desk.json')
    try {
      const first = harness(200, file)
      first.set(agents, [row('defer-me')])
      first.chief.sync()
      await first.chief.control('hello', 0)
      first.chief.listen()
      await first.chief.ask('I’ll revisit that later.')
      expect(first.language.ask).not.toHaveBeenCalled()
      expect(first.language.speak.mock.calls.at(-1)?.[0]).toMatch(/Decisions/)
      expect(first.reply).not.toHaveBeenCalled()
      await first.chief.ask('My priority is shipping.')
      first.chief.close()
      expect(readFileSync(file, 'utf8')).not.toMatch(/defer-me|Should I wait|private-/)
      const next = harness(200, file)
      next.set(agents, [{ ...row('defer-me'), at: 47 }])
      next.chief.sync()
      await next.chief.control('hello', 0)
      await vi.advanceTimersByTimeAsync(3600000)
      expect(next.language.speak).not.toHaveBeenCalled()
      next.set(agents, [{ ...row('defer-me'), text: 'Should we ship blue?' }])
      next.chief.sync()
      await vi.advanceTimersByTimeAsync(5000)
      expect(next.language.speak).toHaveBeenCalledOnce()
      next.chief.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
  it('names the new kind of notice behind an older question and never teases another update', async () => {
    vi.useFakeTimers()
    const { chief, set, language } = harness()
    set(agents, [row('one')])
    chief.sync()
    await chief.control('hello', 0)
    set(agents, [row('one'), { ...row('two'), agentId: agents[3].id }])
    chief.sync()
    await vi.advanceTimersByTimeAsync(65000)
    expect(language.speak.mock.calls.at(-1)?.[0]).toBe('One decision needs you.')
    chief.close()
  })
  it('snoozes just the visible issue and retires it when resolved elsewhere', async () => {
    vi.useFakeTimers()
    const { chief, set, sent, language } = harness()
    const a = { ...row('a'), at: 123 },
      b = { ...row('b'), at: 456, agentId: agents[3].id }
    set(agents, [a, b])
    chief.sync()
    const first = sent.filter((m) => m.t === 'chief.focus').at(-1)!
    await chief.control('later', first.id)
    const next = sent.filter((m) => m.t === 'chief.focus').at(-1)!
    expect(next.row).not.toBe(first.row)
    await chief.control('later', first.id)
    expect(sent.filter((m) => m.t === 'chief.focus').at(-1)).toEqual(next)
    set(agents)
    chief.sync()
    await vi.advanceTimersByTimeAsync(601000)
    expect(language.speak).not.toHaveBeenCalled()
    expect(sent.filter((m) => m.t === 'chief.focus').at(-1)!.row).toBe('')
  })
  it('leaves a deferred question in Decisions without a timed reminder, and respects Silent', async () => {
    vi.useFakeTimers()
    const { chief, set, sent, language } = harness()
    set(agents, [row('a')])
    chief.sync()
    await chief.control('later', sent.find((m) => m.t === 'chief.focus')!.id)
    await vi.advanceTimersByTimeAsync(599990)
    expect(language.speak).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(5200)
    expect(language.speak).not.toHaveBeenCalled()
    await chief.control('news', 'a')
    expect(language.speak.mock.calls.at(-1)?.[0]).toContain('Should I wait?')
    await chief.control('quiet', 0)
    set(agents, [row('b')])
    chief.sync()
    await vi.advanceTimersByTimeAsync(120000)
    expect(sent.filter((m) => m.t === 'chief.focus').at(-1)!.row).toBe('b')
    expect(language.speak).toHaveBeenCalledOnce()
  })
  it('will draft the selected reply and comes back when the addressed worker actually finishes', async () => {
    const { chief, set, sent, language, reply } = harness()
    set(agents, [row('card')])
    chief.sync()
    language.ask.mockResolvedValueOnce({ ...draft, to: [1] })
    await chief.control('draft', sent.find((m) => m.t === 'chief.focus')!.id)
    const proposed = sent.find((m) => m.t === 'chief.answer')!
    expect(proposed.target).toBe('Worker 2')
    expect(reply).not.toHaveBeenCalled()
    await chief.control('confirm', proposed.id)
    expect(reply).toHaveBeenCalledOnce()
    set(agents)
    chief.sync()
    chief.started(agents[2].id)
    chief.summary(agents[2].id, 'Report is ready.')
    expect(sent.filter((m) => m.t === 'chief.focus').at(-1)).toMatchObject({ kind: 'result', line: 'Report is ready.' })
  })
  it('follows a named worker by voice, and keeps failures visible until work resumes', async () => {
    const { chief, sent, language, send } = harness()
    language.ask.mockResolvedValueOnce({
      answer: 'I will follow the build.',
      to: [],
      message: '',
      watch: [4],
    } as typeof draft)
    await chief.ask('Let me know when Worker 3 is done.')
    expect(send).not.toHaveBeenCalled()
    chief.failed(agents[3].id)
    expect(sent.filter((m) => m.t === 'chief.focus').at(-1)).toMatchObject({ kind: 'failed' })
    chief.started(agents[3].id)
    expect(sent.filter((m) => m.t === 'chief.focus').at(-1)!.kind).not.toBe('failed')
  })
  it('coalesces a burst, speaks no private content, never asks the model to do it', async () => {
    vi.useFakeTimers()
    const { chief, language, set } = harness()
    const rows = Array.from({ length: 8 }, (_, i) => row('n' + i))
    set(agents, rows)
    for (const _r of rows) chief.sync()
    await vi.advanceTimersByTimeAsync(5500)
    expect(language.speak).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(language.speak.mock.calls)).not.toMatch(/Should|Worker|private-/)
    expect(language.ask).not.toHaveBeenCalled()
    chief.sync()
    await vi.advanceTimersByTimeAsync(65000)
    expect(language.speak).toHaveBeenCalledTimes(1)
  })
  it('keeps new questions through the cooldown but skips ones resolved in the meantime', async () => {
    vi.useFakeTimers()
    const { chief, language, set, audio } = harness()
    set(agents, [row('a')])
    chief.sync()
    await vi.advanceTimersByTimeAsync(4200)
    expect(language.speak).toHaveBeenCalledOnce()
    set(agents, [row('b'), row('c')])
    chief.sync()
    await vi.advanceTimersByTimeAsync(4000)
    expect(language.speak).toHaveBeenCalledOnce()
    set(agents, [row('c')])
    await vi.advanceTimersByTimeAsync(61000)
    expect(audio).toHaveBeenCalledTimes(4) // two deliveries, two packets each
    expect(language.speak).toHaveBeenCalledOnce()
    expect(JSON.stringify(language.speak.mock.calls.at(-1))).toContain('One decision')
  })
  it('folds 100 completions into a single batch without a hundred trips over USB', async () => {
    vi.useFakeTimers()
    const { chief, sent, language } = harness()
    chief.sync()
    sent.length = 0
    for (const a of agents) {
      chief.started(a.id)
      chief.done(a.id)
      chief.summary(a.id, 'Done.')
    }
    await vi.advanceTimersByTimeAsync(500)
    expect(sent.filter((m) => m.t === 'chief.focus')).toHaveLength(1)
    expect(sent.at(-1)?.finished).toBe(100)
    expect(language.speak).not.toHaveBeenCalled()
  })
  it('surfaces actual end-of-turn test counts and clears them on a new run', async () => {
    vi.useFakeTimers()
    const { chief, sent, language } = harness()
    const a = agents[2].id
    chief.started(a)
    chief.stats(a, { testsFailed: 3, testsPassed: 24, commits: 1 })
    chief.done(a)
    chief.summary(a, 'Ready for a look.')
    await vi.advanceTimersByTimeAsync(5000)
    expect(sent.filter((m) => m.t === 'chief.focus').at(-1)).toMatchObject({
      kind: 'ci',
      line: expect.stringContaining('3 failed'),
    })
    expect(language.speak).toHaveBeenCalledOnce()
    expect(language.ask).not.toHaveBeenCalled()
    chief.started(a)
    chief.stats(a, { testsFailed: 0, testsPassed: 27 })
    chief.done(a)
    await vi.advanceTimersByTimeAsync(500)
    expect(sent.filter((m) => m.t === 'chief.focus').at(-1)?.kind).toBe('')
  })
  it('returns a result after lock without keeping its private text or speaking while away', async () => {
    vi.useFakeTimers()
    const { chief, sent, language } = harness()
    language.ask.mockResolvedValueOnce({ answer: 'Following.', to: [], watch: [4], message: '' } as typeof draft)
    await chief.ask('Follow Worker 3.')
    chief.sleep()
    sent.length = 0
    language.speak.mockClear()
    chief.summary(agents[3].id, 'Private work is finished.')
    await vi.advanceTimersByTimeAsync(70000)
    expect(sent).toHaveLength(0)
    expect(language.speak).not.toHaveBeenCalled()
    chief.wake()
    await vi.advanceTimersByTimeAsync(4100)
    expect(sent.find((m) => m.t === 'chief.focus')).toMatchObject({ kind: 'result', name: 'Worker 3', watched: 0 })
    expect(JSON.stringify(sent)).not.toContain('Private work')
    expect(language.speak).toHaveBeenCalledOnce()
  })
  it('pins a tapped draft to the live question even when the model omits the recipient', async () => {
    const { chief, set, sent, language, reply } = harness()
    set(agents, [row('live')])
    chief.sync()
    language.ask.mockResolvedValueOnce({ ...draft, to: [] })
    await chief.control('draft', sent.find((m) => m.t === 'chief.focus')!.id)
    const proposed = sent.find((m) => m.t === 'chief.answer')!
    expect(proposed).toMatchObject({ target: 'Worker 2', text: draft.message })
    expect(reply).not.toHaveBeenCalled()
    await chief.control('confirm', proposed.id)
    expect(reply).toHaveBeenCalledWith(draft.message)
  })
  it('cannot redirect a tapped draft by returning a different model recipient', async () => {
    const { chief, set, sent, language, reply, send } = harness()
    set(agents, [row('live')])
    chief.sync()
    language.ask.mockResolvedValueOnce({ ...draft, to: [2] })
    await chief.control('draft', sent.find((m) => m.t === 'chief.focus')!.id)
    const response = sent.find((m) => m.t === 'chief.answer')!
    expect(response.target).toBe('')
    expect(response.text).toBe('I couldn’t verify that reply. Nothing was sent.')
    await chief.control('confirm', response.id)
    expect(reply).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
  })
  it('requests a shorter draft once without chopping off the end', async () => {
    const { chief, set, sent, language } = harness()
    set(agents, [row('short')])
    chief.sync()
    language.ask.mockResolvedValueOnce({ ...draft, to: [], message: 'x'.repeat(122) })
    language.ask.mockResolvedValueOnce({ ...draft, to: [], message: 'Hold the release until the checks pass.' })
    await chief.control('draft', sent.find((m) => m.t === 'chief.focus')!.id)
    expect(sent.find((m) => m.t === 'chief.answer')).toMatchObject({
      target: 'Worker 2',
      text: 'Hold the release until the checks pass.',
    })
    expect(language.ask).toHaveBeenCalledTimes(2)
  })
  it('fits an oversized voice draft without changing the chosen agents', async () => {
    for (const redirected of [false, true]) {
      const { chief, language, sent, send } = harness()
      language.ask.mockResolvedValueOnce({ ...draft, message: 'z'.repeat(110) })
      language.ask.mockResolvedValueOnce({ ...draft, to: redirected ? [3] : draft.to, message: 'Hold the release.' })
      await chief.ask('Tell the first two to hold the release.')
      const answer = sent.find((m) => m.t === 'chief.answer')!
      expect(answer.target).toBe(redirected ? '' : 'Worker 0 + Worker 1')
      expect(send).not.toHaveBeenCalled()
    }
  })
  it('remembers a spoken priority, style and token target locally, then forgets on request', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'pro-desk-'))
    const file = join(folder, 'desk.json')
    try {
      const { chief, language } = harness(200, file)
      await chief.ask('Remember that my priority is the checkout release.')
      await chief.ask('Remember I prefer short updates.')
      await chief.ask('Warn me at 100,000 tokens today.')
      expect(language.ask).not.toHaveBeenCalled()
      expect(statSync(file).mode & 0o777).toBe(0o600)
      const again = harness(200, file)
      await again.chief.ask('What is the best move?')
      const data = JSON.parse(again.language.ask.mock.calls[0][0])
      expect(data.preferences).toMatchObject({
        priority: 'the checkout release',
        style: 'short updates',
        tokenLimit: 100000,
      })
      await again.chief.ask('Forget my preferences.')
      expect(readFileSync(file, 'utf8')).not.toMatch(/checkout|short updates|100000|private-/)
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  })
  it('snoozes a failing check only for sessions in the same project', async () => {
    const { chief, set, tabs, sent } = harness()
    const failures = agents.slice(0, 3).map((agent, i) =>
      ({ ...row('test-' + i), text: 'Checkout tests failed.', agentId: agent.id }))
    tabs.push({ id: 'app', name: 'App', agentIds: [agents[0].id, agents[1].id] },
      { id: 'site', name: 'Site', agentIds: [agents[2].id] })
    set(agents, failures)
    chief.sync()
    const top = () => sent.filter(m => m.t === 'chief.focus').at(-1)!
    expect(top()).toMatchObject({ row: 'test-0', group: 2 })
    await chief.control('later', top().id)
    expect(top()).toMatchObject({ row: 'test-2', group: 1 })
    chief.close()
  })
  it('keeps ambiguous check owners separate when tabs change', () => {
    const { chief, set, tabs, sent } = harness()
    const pair = agents.slice(1, 3).map(agent => agent.id)
    set(agents, pair.map(id => ({ ...row(id), agentId: id, text: 'Checkout tests failed.' })))
    const group = () => {
      chief.sync()
      return sent.filter(m => m.t === 'chief.focus').at(-1)?.group
    }
    tabs.push({ id: 'one', name: 'App', agentIds: pair })
    expect(group()).toBe(2)
    tabs.push({ id: 'two', name: 'Web', agentIds: [pair[0]] })
    expect(group()).toBe(1)
    tabs.splice(0, 1)
    expect(group()).toBe(1)
    tabs[0].agentIds = []
    expect(group()).toBe(1)
    chief.close()
  })
  it('groups matching failed checks, favours the remembered goal and keeps separate question IDs', async () => {
    const { chief, set, sent } = harness()
    await chief.ask('Remember my priority is checkout.')
    set(
      agents,
      ['Profile tests failed.', 'Checkout tests failed.', 'Checkout tests failed.'].map((text, i) => ({
        ...row('n' + i),
        text,
        agentId: agents[i].id,
      })),
    )
    chief.sync()
    const top = sent.filter((m) => m.t === 'chief.focus').at(-1)!
    expect(top).toMatchObject({ row: 'n1', group: 2 })
    await chief.control('later', top.id)
    expect(sent.filter((m) => m.t === 'chief.focus').at(-1)?.row).toBe('n0')
  })
  it('tracks unique test reports, commits and token use, then flags pressure without inventing spend', async () => {
    vi.useFakeTimers()
    const { chief, sent } = harness()
    await chief.ask('Warn me at 100000 tokens today.')
    const a = agents[1].id
    for (const i of [1, 2, 3]) {
      chief.started(a)
      chief.stats(a, { testsPassed: 2, testsFailed: 0, commits: i === 1 ? 1 : 0, tokensIn: 27000, tokensOut: 3000 })
      chief.done(a)
      chief.summary(a, 'Finished.')
    }
    await vi.advanceTimersByTimeAsync(420)
    expect(sent.filter((m) => m.t === 'chief.today').at(-1)).toMatchObject({
      turns: 3,
      commits: 1,
      passed: 6,
      tokens: 90000,
    })
    expect(sent.filter((m) => m.t === 'chief.focus').at(-1)).toMatchObject({ kind: 'budget' })
    vi.setSystemTime(Date.now() + 86400000)
    chief.sync(true)
    expect(sent.filter((m) => m.t === 'chief.today').at(-1)).toMatchObject({ turns: 0, tokens: 0 })
  })
  it('protects focus time and brings back only the outstanding decisions', async () => {
    vi.useFakeTimers()
    const { chief, sent, language, set } = harness()
    await chief.control('focus', 0)
    set(agents, [row('q')])
    chief.sync()
    await vi.advanceTimersByTimeAsync(24 * 60000)
    expect(language.speak).not.toHaveBeenCalled()
    expect(sent.filter((m) => m.t === 'chief.focus').at(-1)?.row).toBe('q')
    await vi.advanceTimersByTimeAsync(67000)
    expect(language.speak).toHaveBeenCalledOnce()
  })
  it('only opens a review on a fresh clean test run after a confirmed handoff, at most once', async () => {
    for (const outcome of ['pass', 'failed', 'changed', 'no-tests', 'sleep', 'cancel', 'expired']) {
      const { chief, send, language, sent, set } = harness()
      chief.keys.library(agents)
      language.ask.mockResolvedValueOnce({ ...draft, to: [1], reviewer: 2 } as typeof draft)
      await chief.ask('Have Worker 0 fix CI, then ask Worker 1 to review after tests pass.')
      const proposal = sent.find((m) => m.t === 'chief.answer')!
      expect(proposal.text).toContain('Worker 1')
      expect(send).not.toHaveBeenCalled()
      await chief.confirm(proposal.id as number)
      expect(send).toHaveBeenCalledTimes(1)
      const a = agents[0].id
      chief.started(a)
      if (outcome === 'changed') set([agents[0], { ...agents[1], machineId: 'elsewhere' }])
      if (outcome === 'sleep') chief.sleep()
      if (outcome === 'cancel') await chief.control('cancelReview', 0)
      if (outcome === 'expired') {
        vi.useFakeTimers()
        vi.setSystemTime(Date.now() + 3700000)
      }
      if (outcome !== 'no-tests') chief.stats(a, { testsPassed: 5, testsFailed: outcome === 'failed' ? 1 : 0 })
      await Promise.all([chief.done(a), chief.done(a)])
      expect(send).toHaveBeenCalledTimes(outcome === 'pass' ? 2 : 1)
      expect(sent.filter((m) => m.t === 'chief.keys')).toHaveLength(2)
      if (outcome === 'pass')
        expect(send.mock.calls[1]).toEqual([agents[1].id, expect.stringMatching(/Review Worker 0/)])
      vi.useRealTimers()
    }
  })
  it('spots three high-usage turns without commit evidence and holds a failed handoff', async () => {
    vi.useFakeTimers()
    const { chief, sent } = harness()
    for (let n = 0; n < 3; n++) {
      chief.started('private-1')
      chief.stats('private-1', { tokensIn: 50000 })
      chief.done('private-1')
    }
    await vi.advanceTimersByTimeAsync(500)
    expect(sent.filter((m) => m.t === 'chief.focus').at(-1)).toMatchObject({ kind: 'pace' })
    chief.started('private-1')
    chief.stats('private-1', { commits: 1 })
    chief.done('private-1')
    await vi.advanceTimersByTimeAsync(500)
    expect(sent.filter((m) => m.t === 'chief.focus').at(-1)?.kind).not.toBe('pace')
  })
  it('paces a large USB snapshot and releases it on a bounded timeout without reordering', async () => {
    vi.useFakeTimers()
    const { ChiefWindow } = await import('./chiefWindow.js')
    const queued: number[] = []
    const w = new ChiefWindow(() => {})
    const push = (n: number) => {
      const receipt = w.reserve(700)
      return w.send(receipt, async () => {
        queued.push(n)
      })
    }
    const first = [push(1), push(2), push(3), push(4)]
    await vi.advanceTimersByTimeAsync(2)
    expect(queued).toEqual([1, 2, 3])
    w.ack(200)
    await vi.advanceTimersByTimeAsync(1)
    expect(queued).toHaveLength(3)
    w.ack(1)
    await Promise.all(first)
    expect(queued).toEqual([1, 2, 3, 4])
    const second = [push(5), push(6), push(7)]
    await vi.advanceTimersByTimeAsync(250)
    await Promise.all(second)
    expect(queued).toEqual([1, 2, 3, 4, 5, 6, 7])
  })
  it('uses both names spoken, even if the model guesses a third reviewer', async () => {
    const { chief, language, sent } = harness()
    language.ask.mockResolvedValueOnce({ ...draft, to: [1], reviewer: 2 } as typeof draft)
    await chief.ask('Ask Worker 0 to fix the build, then Worker 3 to review after tests pass.')
    expect(sent.find((f) => f.t === 'chief.answer')).toMatchObject({
      target: 'Worker 0',
      reviewer: 'Worker 3',
      first: draft.message,
    })
  })
  it('does not release a review after a stop or a failure reported by the worker', async () => {
    const { chief, language, sent, send } = harness()
    language.ask.mockResolvedValueOnce({ ...draft, to: [1], reviewer: 2 } as typeof draft)
    await chief.ask('Ask Worker 0 to fix CI then Worker 1 to review if tests pass.')
    await chief.confirm(sent.find((f) => f.t === 'chief.answer')!.id as number)
    chief.started(agents[0].id)
    chief.summary(agents[0].id, 'Tests failed. Needs a second look.')
    chief.stats(agents[0].id, { testsPassed: 1, testsFailed: 0 })
    await chief.done(agents[0].id)
    expect(send).toHaveBeenCalledOnce()
  })
  it.each(['sent', 'queued', 'unconfirmed', 'held'])(
    'answers from the latest plan after review was %s',
    async (mode) => {
      const { chief, language, sent, send } = harness()
      for (const i of [0, 1]) chief.summary(agents[i].id, 'Checkout tests failed.')
      chief.sync()
      await chief.control('hello', 0)
      const answer = () => sent.filter((f) => f.t === 'chief.answer').at(-1)!
      await chief.ask('Do it.')
      await chief.confirm(answer().id as number)
      chief.started(agents[0].id)
      await chief.ask('What happened with that?')
      expect(answer().text).toMatch(/wait.*Worker 0.*pass.*Worker 1/i)
      send.mockResolvedValueOnce(
        mode === 'unconfirmed' ? { ok: false } : mode === 'queued' ? { ok: true, queued: true } : { ok: true },
      )
      chief.stats(agents[0].id, { testsPassed: 34, testsFailed: mode === 'held' ? 1 : 0 })
      await chief.done(agents[0].id)
      await chief.ask('Where did we land?')
      expect(answer().text).toMatch(new RegExp(mode, 'i'))
      if (mode === 'sent') {
        expect(answer().text).toMatch(/Worker 0.*34.*Worker 1/i)
        chief.started(agents[1].id)
        const today = () => sent.filter((f) => f.t === 'chief.today').at(-1)!.review
        expect(today()).toBe('Worker 1 reviewing')
        chief.stats(agents[1].id, { testsPassed: 13, testsFailed: 2 })
        await chief.done(agents[1].id)
        expect(today()).toBe('Worker 1 · 2 failed tests')
        await chief.ask('Any update on that?')
        expect(answer().text).toMatch(/Worker 1.*2.*fail/i)
      }
      expect(answer().target).toBe('')
      expect(send).toHaveBeenCalledTimes(mode === 'held' ? 1 : 2)
      expect(language.ask).not.toHaveBeenCalled()
      chief.close()
    },
  )
  it('offers a ready pair on the first alert and accepts Do it without a separate briefing', async () => {
    vi.useFakeTimers()
    const { chief, language, sent, send } = harness()
    for (const i of [0, 1, 2]) chief.summary(agents[i].id, 'Checkout tests failed.')
    await vi.advanceTimersByTimeAsync(5000)
    expect(language.speak).toHaveBeenCalledTimes(1)
    const cue = language.speak.mock.calls[0][0]
    expect(cue).toMatch(/3 agents.*one fix.*another review/i)
    expect(cue).not.toMatch(/Worker|Checkout|private-/i)
    expect(sent.some((f) => f.t === 'chief.answer')).toBe(false)
    chief.listen()
    await chief.ask('Do it.')
    const preview = sent.filter((f) => f.t === 'chief.answer').at(-1)!
    expect(preview).toMatchObject({ target: 'Worker 0', reviewer: 'Worker 1' })
    expect(language.speak.mock.calls.at(-1)?.[0]).toBe(
      'With your approval, Worker 0 goes first and Worker 1 reviews if tests pass.',
    )
    expect(language.ask).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
    await chief.confirm(preview.id as number)
    expect(send).toHaveBeenCalledOnce()
    chief.started(agents[0].id)
    chief.stats(agents[0].id, { testsPassed: 34, testsFailed: 0 })
    await chief.done(agents[0].id)
    expect(send.mock.calls[1]).toEqual([agents[1].id, expect.stringMatching(/Review Worker 0/)])
    chief.close()
  })
  it('starts with the same actionable plan at hello and can skip a busy reviewer', async () => {
    const { chief, language, sent, set, send } = harness()
    set(agents.map((a, i) => (i === 1 ? { ...a, status: 'question' } : a)))
    for (const i of [0, 1, 2]) chief.summary(agents[i].id, 'Checkout tests failed.')
    chief.sync()
    await chief.control('hello', 0)
    expect(language.speak.mock.calls[0][0]).toMatch(/one fix.*another review/i)
    await chief.ask('Show me the plan.')
    expect(sent.filter((f) => f.t === 'chief.answer').at(-1)).toMatchObject({
      target: 'Worker 0',
      reviewer: 'Worker 2',
    })
    expect(send).not.toHaveBeenCalled()
    chief.close()
  })
  it.each(["That's all.", 'That’s all, thanks!', 'Stop listening.', 'End chat.'])(
    'leaves the mic closed on %s without another spoken answer or agent action',
    async (words) => {
      const { chief, set, sent, language, send, reply } = harness()
      set(agents, [row('one')])
      await chief.ask('Who needs me?')
      chief.listen()
      await chief.ask(words)
      expect(sent.at(-1)).toEqual({ t: 'chief.end' })
      expect(language.speak).toHaveBeenCalledOnce()
      expect(language.ask).not.toHaveBeenCalled()
      expect(send).not.toHaveBeenCalled()
      expect(reply).not.toHaveBeenCalled()
      chief.close()
    },
  )
  it('delivers a spoken sign-off addressed to an agent directly', async () => {
    const { chief, set, sent, reply } = harness()
    set(agents, [row('one')])
    await chief.ask('Who needs me?')
    chief.listen()
    await chief.ask("Reply, that's all.")
    expect(sent.at(-1)).toMatchObject({ t:'chief.answer', target:'', text:expect.stringContaining('I told Worker 2') })
    expect(reply).toHaveBeenCalledExactlyOnceWith("that's all.")
    chief.close()
  })
  it('uses the actual question route when the player roster lags behind the decision', async () => {
    const { chief, set, sent, reply, send, language } = harness()
    const active = row('current')
    set(agents, [active])
    await chief.control('news', active.id)
    chief.listen()
    set(agents.filter(a=>a.id!==active.agentId), [{...active}])
    await chief.ask('Use staging first.')
    expect(reply).toHaveBeenCalledExactlyOnceWith('Use staging first.')
    expect(sent.at(-1)).toMatchObject({target:'',remaining:0,text:expect.stringContaining('I told Worker 2')})
    expect(send).not.toHaveBeenCalled()
    expect(language.ask).not.toHaveBeenCalled()
    chief.close()
  })
  it('never sends a tapped reply to a replacement question or routes it by name', async () => {
    const { chief, set, sent, reply, send, pin } = harness()
    set(agents, [row('initial')])
    await chief.control('news','initial')
    chief.listen()
    set(agents,[{...row('initial'),text:'Deploy now?'}])
    await chief.ask('Yes.')
    expect(sent.at(-1)).toMatchObject({target:'',text:expect.stringMatching(/changed|closed/i)})
    expect(reply).not.toHaveBeenCalled()
    expect(pin).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
    chief.close()
  })
  it('reads the actual question on double tap and pins a spoken reply to that question', async () => {
    const { chief, set, language, sent, reply, send } = harness()
    set(agents, [row('first')])
    chief.sync()
    await chief.control('news', 0)
    expect(language.speak.mock.calls.at(-1)?.[0]).toBe('Worker 2 asks, “Should I wait?”')
    set(agents, [{ ...row('second'), agentId: agents[3].id }, row('first')])
    chief.listen()
    await chief.ask('Reply, wait for me.')
    expect(sent.at(-1)).toMatchObject({ t: 'chief.answer', target:'', text:expect.stringContaining('I told Worker 2') })
    expect(language.ask).not.toHaveBeenCalled()
    expect(reply).toHaveBeenCalledExactlyOnceWith('wait for me.')
    expect(send).not.toHaveBeenCalled()
    chief.close()
  })
  it('speaks the underlying update when a notice is informational', async () => {
    const { chief, set, language } = harness()
    set(agents, [{ ...row('first'), text: 'Build failed.', act: '' }])
    chief.sync()
    await chief.control('news', 0)
    expect(language.speak.mock.calls.at(-1)?.[0]).toContain('Build failed.')
    expect(language.ask).not.toHaveBeenCalled()
    chief.close()
  })
  it('reads the exact Today decision even if someone else has moved ahead of it', async () => {
    const { chief, set, sent, reply } = harness()
    const first = { ...row('first'), agentId: agents[3].id, text: 'Which build?' }
    set(agents, [first, row('chosen')])
    chief.sync()
    await chief.control('news', 'chosen')
    expect(sent.at(-1)).toMatchObject({ t: 'chief.answer', asker: 'Worker 2', question: 'Should I wait?' })
    set(agents, [first])
    await chief.control('news', 'chosen')
    expect(sent.at(-1)?.text).toMatch(/no longer waiting/)
    expect(reply).not.toHaveBeenCalled()
    chief.close()
  })
  it('opens a quiet conversation with a question', async () => {
    const { chief, language, set } = harness()
    set(agents, [])
    await chief.control('hello', 0)
    expect(language.speak.mock.calls[0][0]).toBe('I’m here. What’s on your mind?')
    chief.close()
  })
  it('keeps the recommendation and the count in the spoken and visible question briefing', async () => {
    const { chief, set, language, sent } = harness()
    set(agents, [row('first'), { ...row('second'), agentId: agents[3].id }])
    chief.sync()
    await chief.control('brief', 0)
    const words = 'I’d answer Worker 2 first. You have 2 questions waiting.'
    expect(sent.filter((m) => m.t === 'chief.answer').at(-1)?.text).toBe(words)
    expect(language.speak.mock.calls.at(-1)?.[0]).toBe(words)
    expect(language.ask).not.toHaveBeenCalled()
    chief.close()
  })
  it('explains a pending decision and a missing briefing without directing the person to controls', async () => {
    const { chief, set, language, sent } = harness()
    set(agents, [row('one'), row('two')])
    chief.sync()
    await chief.ask('Who needs me?')
    expect(sent.at(-1)?.text).toBe('You have decisions waiting, but I can’t take a voice reply for them.')
    language.ask.mockRejectedValueOnce(new Error('unavailable'))
    await chief.ask('What changed?')
    expect(sent.at(-1)?.text).toBe('I couldn’t get an answer just now.')
    chief.close()
  })
  it.each(['explain', 'spoken'])('turns a reported failure into a one-worker preview via %s', async (action) => {
    const { chief, language, set, sent, send, reply } = harness()
    set(agents, [row('other')])
    chief.stats(agents[4].id, { testsPassed: 5, testsFailed: 1 })
    chief.done(agents[4].id)
    const last = () => sent.filter((f) => f.t === 'chief.answer').at(-1)!
    if (action === 'explain') await chief.control('explain', sent.filter((f) => f.t === 'chief.focus').at(-1)?.id)
    else await chief.ask('What would you do?')
    expect(last().text).toBe('Worker 4 reported 1 failed, 5 passed. I’d ask for a fix and a rerun.')
    expect(language.speak.mock.calls.at(-1)?.[0]).toBe(last().text)
    expect(last().target).toBe('')
    chief.listen()
    await chief.ask('Do it.')
    const preview = last()
    expect(preview).toMatchObject({ target: 'Worker 4', text: expect.stringMatching(/failing check.*rerun/) })
    expect(preview.reviewer).toBeUndefined()
    expect(language.ask).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
    if (action === 'spoken') chief.started(agents[4].id)
    await chief.confirm(preview.id as number)
    if (action === 'explain') expect(send.mock.calls).toEqual([[agents[4].id, preview.text]])
    else expect(send).not.toHaveBeenCalled()
    expect(reply).not.toHaveBeenCalled()
    chief.close()
  })
  it.each([6, 0])('reports a watched fix with %i known passes without nagging about an older decision', async (passed) => {
    vi.useFakeTimers()
    const { chief, language, set, sent, send, reply } = harness()
    set(agents, [row('q')])
    chief.stats(agents[4].id, { testsPassed: 5, testsFailed: 1 })
    chief.done(agents[4].id)
    await vi.advanceTimersByTimeAsync(4000)
    const last = () => sent.filter((f) => f.t === 'chief.answer').at(-1)!
    await chief.ask('What would you do?')
    await chief.ask('Do it.')
    await chief.confirm(last().id as number)
    expect(send).toHaveBeenCalledOnce()
    chief.started(agents[4].id)
    if (passed) chief.stats(agents[4].id, { testsPassed: passed, testsFailed: 0 })
    chief.done(agents[4].id)
    chief.summary(agents[4].id, 'Private workspace detail.')
    language.speak.mockClear()
    await vi.advanceTimersByTimeAsync(61000)
    expect(language.speak).toHaveBeenCalledOnce()
    const line = language.speak.mock.calls[0][0]
    expect(line).not.toMatch(/question|decision|another update/)
    expect(line).not.toMatch(/private|Worker|Should|merged|shipped/i)
    if (passed) expect(line).toMatch(/6 (?:passing )?tests?/)
    else expect(line).not.toMatch(/pass|green/i)
    await chief.ask('Where did we land?')
    expect(last().text).toMatch(/Worker 4/)
    if (passed) expect(last().text).toMatch(/6 passing tests/i)
    else expect(last().text).toMatch(/no test|without.*test/i)
    await chief.ask('Who needs me?')
    expect(last()).toMatchObject({ asker: 'Worker 2', question: 'Should I wait?' })
    expect(language.ask).not.toHaveBeenCalled()
    expect(send).toHaveBeenCalledOnce()
    expect(reply).not.toHaveBeenCalled()
    chief.close()
  })
  it('asks for a recommendation only about the visible question before starting a spoken walk', async () => {
    const { chief, set, language, reply, send, sent } = harness()
    set(agents, [row('q'), { ...row('q2'), agentId: agents[3].id, text: 'An unrelated decision?' }])
    chief.sync()
    language.ask.mockResolvedValueOnce({ answer: 'Here’s my suggestion.', to: [1], message: 'Wait for tests.' })
    await chief.ask('What would you do?')
    const input = language.ask.mock.calls[0][0]
    expect(JSON.parse(input).workspace.team).toHaveLength(1)
    expect(input).not.toMatch(/Worker 3|An unrelated decision/)
    const last = sent.filter((f) => f.t === 'chief.answer').at(-1)!
    expect(last).toMatchObject({ target: 'Worker 2', text: 'Wait for tests.' })
    expect(language.speak.mock.calls.at(-1)?.[0]).toBe('To Worker 2. “Wait for tests.” Send it?')
    expect(reply).not.toHaveBeenCalled()
    await chief.confirm(last.id as number)
    expect(reply.mock.calls).toEqual([['Wait for tests.']])
    expect(send).not.toHaveBeenCalled()
    chief.close()
  })
  it('turns a shared failure into a suggested plan, then "do it" into a physical preview', async () => {
    const { chief, set, language, sent, send } = harness()
    for (const i of [0, 1]) chief.summary(agents[i].id, 'Checkout tests failed.')
    await chief.ask('What is your plan?')
    expect(sent.at(-1)?.text).toBe('I’d have Worker 0 isolate the failure and Worker 1 review after tests pass.')
    await chief.ask('Do it.')
    expect(language.ask).not.toHaveBeenCalled()
    const last = sent.filter((f) => f.t === 'chief.answer').at(-1)!
    expect(last).toMatchObject({ target: 'Worker 0', reviewer: 'Worker 1' })
    expect(send).not.toHaveBeenCalled()
    set(agents.slice(1))
    await chief.confirm(last.id as number)
    expect(send).not.toHaveBeenCalled()
  })
  it('keeps the first worker’s start when delivery and turn events overlap', async () => {
    const { chief, send, language, sent } = harness()
    language.ask.mockResolvedValueOnce({ ...draft, to: [1], reviewer: 2 } as typeof draft)
    await chief.ask('Have Worker 0 fix CI then Worker 1 review when tests pass.')
    send.mockImplementationOnce(async (id) => {
      chief.started(id)
      return { ok: true }
    })
    await chief.confirm(sent.find((f) => f.t === 'chief.answer')!.id as number)
    chief.stats(agents[0].id, { testsPassed: 8, testsFailed: 0 })
    await chief.done(agents[0].id)
    expect(send).toHaveBeenCalledTimes(2)
  })
  it('returns routine local totals without calling the model or resynthesizing the same answer', async () => {
    const { chief, language, audio } = harness()
    await chief.ask('What changed today?')
    await chief.ask('What changed today?')
    expect(language.ask).not.toHaveBeenCalled()
    expect(language.speak).toHaveBeenCalledOnce()
    expect(audio).toHaveBeenCalledTimes(4)
    chief.sleep()
    chief.wake()
    await chief.ask('What changed today?')
    expect(language.speak).toHaveBeenCalledTimes(2)
  })
  it('avoids conflating generic test counts in unrelated jobs', async () => {
    const { chief, sent } = harness()
    for (const a of agents.slice(0, 3)) {
      chief.started(a.id)
      chief.stats(a.id, { testsFailed: 1, testsPassed: 13 })
      chief.done(a.id)
    }
    expect(sent.filter((f) => f.t === 'chief.focus').at(-1)?.group).toBe(1)
  })
  it.each([
    ['All checks passed.', '[happy] All checks passed.'],
    ['One check failed. Two passed.', '[calmly] One check failed. Two passed.'],
    ['One agent needs you. Want to hear the question?', '[thoughtful] One agent needs you. Want to hear the question?'],
    ['Which task should I open?', '[curious] Which task should I open?'],
    ['[shouting] I’m here.', '[warmly] I’m here.'],
    ['[CI] has not passed yet.', '[calmly] CI has not passed yet.'],
    ['The tests passed. Ship it?', '[curious] The tests passed. Ship it?'],
    ['Codex has 18% left.', '[warmly] Codex has 18% left.'],
  ])('gives Jade one delivery cue for %s only at synthesis', async (words, spoken) => {
    const request = vi
      .fn()
      .mockResolvedValue(new Response(Buffer.alloc(3200), { headers: { 'Content-Type': 'audio/pcm' } }))
    await createRelay('test', request).speak(words, new AbortController().signal)
    const [url, init] = request.mock.calls[0]
    expect(url).toContain('/text-to-speech/g7LVvkPWALzPxOQbF6OE/stream?output_format=pcm_16000')
    expect(JSON.parse(init.body)).toMatchObject({ text: spoken, model_id: 'eleven_v4_turbo' })
  })

  it('uses only the configured models, without redirects or returning relay errors', async () => {
    const f = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ choices: [{ message: { content: JSON.stringify(draft) } }] }))
      .mockResolvedValueOnce(new Response(Buffer.alloc(3200), { headers: { 'Content-Type': 'audio/pcm' } }))
      .mockResolvedValueOnce(new Response('sensitive', { status: 403 }))
    const relay = createRelay('test', f),
      signal = new AbortController().signal
    expect(await relay.ask('a', signal)).toMatchObject(draft)
    expect((await relay.speak('b', signal)).length).toBe(3200)
    expect(f.mock.calls[0][1].body).toContain('qwen/qwen4-35b-a3b')
    expect(f.mock.calls[1][1].body).toContain('eleven_v4_turbo')
    expect(f.mock.calls[1][1].redirect).toBe('error')
    await expect(relay.speak('c', signal)).rejects.toThrow('relay 403')
  })
})

it('compares two named projects from Talk without mixing a third project or sending a reply', async () => {
  const { chief, set, tabs, reports, language, send } = harness()
  set(agents.slice(0,3))
  const names = ['Palette','Garden','Orchard']
  tabs.push(...names.map((name, i) => ({id:'p'+i,name,agentIds:[agents[i].id]})))
  reports.mockImplementation(async id => [id === agents[0].id ? 'Pigment verified' : id === agents[1].id ? 'Seed tray fixed' : 'Trees planted'])
  await chief.ask('Compare Palette and Garden. Which is blocked?')
  const request = JSON.parse(language.ask.mock.calls.at(-1)![0])
  expect(request.projects.map((p:{name:string}) => p.name)).toEqual(names.slice(0,2))
  expect(JSON.stringify(request)).toContain('Pigment verified')
  expect(JSON.stringify(request)).toContain('Seed tray fixed')
  expect(JSON.stringify(request)).not.toContain('Trees planted')
  expect(send).not.toHaveBeenCalled()
  chief.close()
})

it('attributes a spoken correction to the delivered recommendation instead of learning a notification timing rule', async () => {
  vi.useFakeTimers()
  const policy = new ChiefPolicy(join(mkdtempSync(join(tmpdir(),'chief-')),'personal.json'))
  const {chief,set,send,reply} = harness(200,undefined,undefined,undefined,policy)
  const id = 'c_0123456789ab'
  const prompt = 'Two attempts failed. 3 checks are failing.'
  const options = ['Ask the owner','Request a progress check']
  policy.predicted(id,prompt,options,0)
  set(agents,[{...row(id),text:'Two attempts failed. Ask the owner?'}])
  chief.sync()
  await vi.advanceTimersByTimeAsync(3700)
  expect(policy.examples()).toEqual([])
  chief.listen()
  await chief.ask('Instead, request a progress check.')
  expect(policy.examples()).toEqual([{prompt,chosen:options[1],rejected:options[0]}])
  expect(send).not.toHaveBeenCalled()
  expect(reply).not.toHaveBeenCalled()
  chief.close()
})

it('answers a spoken overnight action question from receipts even while an unrelated decision is pending', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'chief-'))
  const policy = new ChiefPolicy(join(dir, 'personal.json'))
  const { chief, set, language, read, send, reply } = harness(200, undefined, undefined, undefined, policy)
  try {
    const id = 'c_0123456789ab'
    policy.predicted(id, 'The same check failed twice.', ['Compare settings and rerun', 'Ask the owner'], 0)
    policy.delivered(id, agents[0], false)
    policy.outcome(id, 'Rerun passed 20 of 20.')
    set(agents, [row('another-decision')])
    chief.sync()
    chief.listen()
    await chief.ask('What did you do while I slept?')
    expect(language.speak.mock.calls[0][0]).toContain('I asked Worker 0 to compare settings and rerun. Rerun passed 20 of 20.')
    expect(language.ask).not.toHaveBeenCalled()
    expect(read).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
    expect(reply).not.toHaveBeenCalled()
    expect(policy.examples()).toEqual([])
  } finally {
    chief.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
