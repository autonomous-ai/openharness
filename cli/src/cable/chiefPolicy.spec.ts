import { describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ChiefPolicy, chiefFile, policyRequest } from './chiefPolicy.js'

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'policy-'))
  const file = chiefFile(root, 'owner')
  const policy = new ChiefPolicy(file)
  return { policy, file, root }
}

describe('the owner’s personal Chief', () => {
  it('keeps a correction, distinguishes this time and refuses a stale settings change', () => {
    const { policy, file, root } = setup()
    expect(policy.feedback('Remember that Mirror waits for review.')).toMatch(/remember/i)
    expect(policy.feedback('Good decision')).toMatch(/which|no recent/i)
    expect(policy.feedback('Just this time')).toBeTruthy()
    const view = policy.view()
    expect(view.preferences.map(p => p.text)).toEqual(['Mirror waits for review'])
    expect(new ChiefPolicy(file).view()).toEqual(view)
    expect(new ChiefPolicy(chiefFile(root, 'else')).view().preferences).toEqual([])
    expect(statSync(file).mode & 0o077).toBe(0)
    expect(policy.edit({ op: 'mode', category: 'replies', mode: 'act', revision: view.revision })).toMatchObject({ ok: true })
    expect(policy.edit({ op: 'forget', id: view.preferences[0].id, revision: view.revision })).toEqual({ error: 'CHIEF_CHANGED' })
    expect(policy.edit({ op: 'forget', id: view.preferences[0].id, revision: policy.view().revision })).toMatchObject({ chief: { preferences: [] } })
    expect(policy.view().modes.replies).toBe('act')
  })
  it('learns only from a real comparison, forget clears derived data, never expands permissions by voice', () => {
    const { policy } = setup()
    policy.proposed('Mirror review', 'Ask the PM')
    expect(policy.examples()).toEqual([])
    expect(policy.feedback('Instead, ask the builder')).toMatch(/record|remember/i)
    expect(policy.examples()).toEqual([{ prompt: 'Mirror review', chosen: 'ask the builder', rejected: 'Ask the PM' }])
    expect(policy.feedback('Always approve everything')).toBeTruthy()
    expect(policy.view().modes.replies).toBe('ask')
    const saved = policy.view()
    expect(saved.history).toHaveLength(1)
    policy.edit({ op: 'forget', id: saved.history[0].id, revision: saved.revision })
    expect(policy.examples()).toEqual([])
    expect(policy.view().history).toEqual([])
  })
  it('bounds personal data, validates commands and never exposes the private training set in a view', async () => {
    const { policy } = setup()
    for (let i = 0; i < 36; i++) policy.feedback('Remember that project ' + i + ' needs review')
    const get = vi.fn(async () => policy)
    expect(await policyRequest(get, { op: 'mode', category: 'replies', mode: 'act', revision: 1, send: true })).toEqual({error:'BAD_DEVICE_SETTINGS'})
    expect(get).not.toHaveBeenCalled()
    expect(await policyRequest(get, { op: 'get' })).toEqual({ ok: true, chief: policy.view() })
    expect(policy.view().preferences).toHaveLength(32)
    expect(JSON.stringify(policy.view()).length).toBeLessThan(12000)
    expect(await policyRequest(async () => undefined, { op: 'get' })).toEqual({error:'CHIEF_UNAVAILABLE'})
    expect(await policyRequest(async () => { throw Error('private') }, { op: 'get' })).toEqual({error:'CHIEF_UNAVAILABLE'})
  })
  it('fails closed on corrupted state', () => {
    const { file } = setup()
    writeFileSync(file, '{"modes":{"replies":"act"}}', { mode: 0o600 })
    expect(() => new ChiefPolicy(file)).toThrow()
  })
})

it('recognizes quiet, late and positive feedback only during the two-minute window', () => {
  vi.useFakeTimers()
  try {
    const { policy } = setup()
    expect(policy.feedback('What decisions did you make?')).toMatch(/No decisions/)
    expect(policy.feedback('Forget that')).toMatch(/No saved preference/)
    expect(policy.feedback('Remember that my password is secret.')).toMatch(/credentials/)
    expect(policy.feedback('Remember that ' + 'x'.repeat(300))).toMatch(/short/)
    expect(policy.feedback('Always ask first.')).toMatch(/remember/)
    expect(policy.feedback('Forget that.')).toMatch(/removed/)
    expect(policy.feedback('What else?')).toBeUndefined()
    policy.proposed('review', 'Notify now')
    expect(policy.feedback('Good decision')).toMatch(/recorded/)
    expect(policy.examples()).toHaveLength(0)
    for (const [words, label] of [['Too late', 'Notify earlier'], ['This can wait', 'Wait']]) {
      policy.proposed('build', 'Notify now')
      expect(policy.feedback(words)).toMatch(/correction/)
      expect(policy.examples().at(-1)?.chosen).toBe(label)
    }
    expect(policy.context().corrections).toHaveLength(2)
    policy.proposed('next', 'Notify now')
    vi.advanceTimersByTime(120000)
    expect(policy.feedback('Too early')).toMatch(/no recent/)
    policy.clear()
    expect(policy.examples()).toEqual([])
    policy.close()
  } finally { vi.useRealTimers() }
})
it('rejects oversized state, unchanged choices, private examples and unavailable storage', () => {
  const { policy, file } = setup()
  policy.record('')
  policy.record('one', {prompt:'x', chosen:'later', rejected:'later'})
  policy.record('two', {prompt:'password needed', chosen:'now', rejected:'wait'})
  policy.record('three', {prompt:'', chosen:'now', rejected:'wait'})
  expect(policy.view().history).toHaveLength(3)
  expect(policy.examples()).toEqual([])
  const id = policy.view().history[0].id
  expect(policy.edit({ op:'forget', revision:3, id })).toMatchObject({ok:true})
  expect(policy.edit({ op:'forget', revision:4, id })).toMatchObject({error:'CHIEF_CHANGED'})
  writeFileSync(file, ' '.repeat(512 * 1024 + 1))
  expect(() => new ChiefPolicy(file)).toThrow()
  const unavailable = new ChiefPolicy(join(file + '-dir', 'state'))
  writeFileSync(file + '-dir','regular file')
  expect(() => unavailable.feedback('Remember that I like short answers')).toThrow()
  expect(unavailable.view()).toMatchObject({revision:0, preferences:[]})
})

it('separates a priority from notes, asks for missing text and lets the owner review what was learned', () => {
  const { policy } = setup()
  expect(policy.feedback('Remember that?')).toBe('What should I remember?')
  expect(policy.feedback('Remember my priority is payroll.')).toBeUndefined()
  policy.feedback('Please remember that releases need tests.')
  expect(policy.context().preferences).toEqual(['releases need tests'])
  policy.record('Held a release')
  expect(policy.feedback('What did you decide while I was away?')).toBe('Held a release')
  expect(policy.mode('followups')).toBe('ask')
})

it('uses a timing correction for the same notice after restart, without generalizing to another team or granting authority', async () => {
  const { policy, file } = setup()
  const release = 'Builder · Ship now?'
  const budget = 'Budget · More credits?'
  policy.proposed(release, 'Notify now')
  policy.feedback('Too late.')
  const again = new ChiefPolicy(file)
  expect(await again.rank([budget, release])).toBe(2)
  expect(await again.rank([budget, 'Another builder · Ship now?'])).toBeUndefined()
  expect(await again.rank([release, release])).toBeUndefined()
  expect(await again.rank(['unrelated'])).toBeUndefined()
  again.proposed(release, 'Notify now')
  again.feedback('This can wait.')
  expect(await again.rank([release, budget])).toBe(2)
  expect(await again.rank([budget, release])).toBe(1)
  const latest = again.view()
  again.edit({ op: 'forget', revision: latest.revision, id: latest.history[0].id })
  expect(await again.rank([budget, release])).toBe(2)
  again.clear()
  expect(await again.rank([release, budget])).toBeUndefined()
  expect(again.mode('replies')).toBe('ask')
})

it('keeps the natural order for ties and lets an uncorrected notice outrank deferred ones', async () => {
  const { policy } = setup()
  policy.record('Draft edit', { prompt:'Team', chosen:'Wait', rejected:'Go' })
  policy.proposed('Team', 'Notify now')
  policy.feedback('Good call.')
  expect(await policy.rank(['Team','Engine'])).toBeUndefined()
  for (const name of ['Team','Engine']) {
    policy.proposed(name, 'Notify now')
    policy.feedback('Too early.')
  }
  expect(await policy.rank(['Engine','Team'])).toBe(1)
  expect(await policy.rank(['Engine','Team','Clock'])).toBe(3)
})

it('never interprets cancellation as a permanent preference', () => {
  const { policy } = setup()
  expect(policy.feedback('Never mind.')).toMatch(/cancel/i)
  expect(policy.feedback('Nevermind.')).toMatch(/cancel/i)
  expect(policy.view().preferences).toEqual([])
})

describe('the prediction before an owner answers', () => {
  const prompt = 'Kite · Missing demo build'
  const actions = ['Wait', 'Ask the builder', 'Ask the lead']

  it('holds out the frozen choice and result through restart, then opens only the action shown', async () => {
    const { policy, file, root } = setup()
    const view = policy.view()
    const options = [...actions]
    const id = 'private-decision-key'
    policy.predicted(id, prompt, options, 2)
    options[2] = 'Changed after the prediction'
    policy.predicted(id, 'Replay', options, 0)
    policy.outcome(id, 'Build verified')
    expect(policy.feedback('Instead, Wait')).toMatch(/no recent/)
    expect(policy.feedback('What did you decide?')).toMatch(/No decisions/)
    expect(policy.view()).toEqual(view)
    expect(policy.context()).toEqual({ preferences: [], corrections: [] })
    expect(policy.examples()).toEqual([])
    expect(readFileSync(file, 'utf8')).not.toContain(id)
    expect(new ChiefPolicy(chiefFile(root, 'another')).review(id)).toBe(false)

    const shown = new ChiefPolicy(file)
    expect(shown.review(id)).toBe(true)
    const first = shown.view()
    expect(first.history).toHaveLength(1)
    expect(first.history[0].text).toContain(actions[2])
    expect(first.history[0].text).toContain('Build verified')
    expect(shown.feedback('What decisions did you make?')).toContain('Build verified')
    expect(shown.edit({ op: 'mode', category: 'replies', mode: 'act', revision: view.revision }))
      .toEqual({ error: 'CHIEF_CHANGED' })
    shown.predicted(id, 'Changed on replay', actions, 0)
    shown.outcome(id, 'Build verified')
    expect(shown.review(id)).toBe(true)
    expect(shown.view()).toEqual(first)
    expect(shown.feedback('Instead, ask the builder.')).toMatch(/correction/)
    const corrected = shown.view()
    expect(corrected.history).toHaveLength(1)
    expect(corrected.history[0].text).toContain('Build verified')
    const pair = { prompt, chosen: actions[1], rejected: actions[2] }
    expect(shown.examples()).toEqual([pair])
    expect(await shown.choose(prompt, actions)).toBe(1)
    expect(await shown.choose('Other team · Missing demo build', actions)).toBe(0)
    expect(shown.mode('replies')).toBe('ask')

    const again = new ChiefPolicy(file)
    expect(again.review(id)).toBe(true)
    again.feedback('Instead, ask the builder')
    expect(again.view()).toEqual(corrected)
    again.outcome(id, 'Reverted on retest')
    expect(again.view().history[0].text).toContain('Reverted on retest')
    expect(again.view().history[0].text).toContain(actions[1])
    expect(again.examples()).toEqual([pair])
    expect(new ChiefPolicy(file).view()).toEqual(again.view())
    again.edit({ op: 'forget', id: corrected.history[0].id, revision: again.view().revision })
    expect(again.review(id)).toBe(false)
    again.outcome(id, 'Late answer')
    expect(new ChiefPolicy(file).examples()).toEqual([])
    expect(readFileSync(file, 'utf8')).not.toContain(prompt)
  })

  it('never teaches silence, approval, the same answer, or a one-off exception', () => {
    const { policy, file } = setup()
    policy.predicted('a', prompt, actions, 2)
    policy.predicted('b', 'Another decision', actions, 0)
    expect(policy.review('a')).toBe(true)
    policy.outcome('a', 'Passed')
    expect(policy.feedback('Good decision')).toMatch(/recorded/)
    expect(policy.view().history[0].text).toMatch(/Agreed/)
    for (const words of ['Instead, ask the lead', 'Just this time', 'Only today', 'Instead, wait, just this time.']) {
      expect(policy.review('a')).toBe(true)
      expect(policy.feedback(words)).toBeTruthy()
      expect(policy.feedback('Instead, Wait')).toMatch(/no recent/)
    }
    policy.review('a')
    expect(policy.review('missing')).toBe(false)
    expect(policy.feedback('Instead, Wait')).toMatch(/no recent/)
    expect(policy.view().history).toHaveLength(1)
    expect(new ChiefPolicy(file).examples()).toEqual([])
    policy.review('a')
    policy.clear()
    expect(policy.feedback('Good call')).toMatch(/no recent/)
    const again = new ChiefPolicy(file)
    expect(again.review('a')).toBe(false)
    expect(again.review('b')).toBe(false)
    expect(again.view().history).toEqual([])
  })

  it('keeps private updates out of settings revisions and ignores late writes after sign-out', async () => {
    const { policy, file } = setup()
    policy.record('First')
    const { revision } = policy.view()
    policy.predicted('a', prompt, actions, 2)
    policy.predicted('b', 'Different team', actions, 1)
    policy.outcome('a', 'Pending')
    expect(policy.edit({ op: 'mode', category: 'replies', mode: 'recommend', revision })).toMatchObject({ ok: true })
    expect(policy.review('a')).toBe(true)
    policy.outcome('a', 'password: hidden')
    policy.outcome('a', '  ')
    expect(policy.view().history.map(h => h.text)).toEqual([expect.stringContaining('[private]'), 'First'])
    expect(readFileSync(file, 'utf8')).not.toContain('hidden')
    policy.close()
    const next = new ChiefPolicy(file)
    next.clear()
    expect(policy.edit({ op: 'mode', category: 'replies', mode: 'act', revision: policy.view().revision }))
      .toEqual({ error: 'CHIEF_UNAVAILABLE' })
    policy.outcome('a', 'Late result')
    policy.predicted('late', prompt, actions, 0)
    expect(policy.review('b')).toBe(false)
    expect(await policy.choose(prompt, actions)).toBe(0)
    expect(new ChiefPolicy(file).view()).toEqual(next.view())
  })

  it('reads version 1, bounds multi-byte predictions and drops empty metadata on forget', () => {
    const { policy, file } = setup()
    policy.record('Legacy')
    const legacy = JSON.parse(readFileSync(file, 'utf8'))
    expect(legacy.version).toBe(1)
    const wide = '界'.repeat(239)
    const options = actions.concat('Investigate', 'Ask me').map((_, i) => wide + i)
    const again = new ChiefPolicy(file)
    for (let i = 0; i < 20; i++) again.predicted(String(i), wide, options, 4)
    const restored = new ChiefPolicy(file)
    expect(restored.view()).toEqual(policy.view())
    expect(restored.review('0')).toBe(false)
    expect(restored.review('19')).toBe(true)
    expect(restored.view().history[0].text.length).toBeLessThanOrEqual(240)
    restored.clear()
    restored.predicted('new', prompt, actions, 0)
    restored.review('new')
    const view = restored.view()
    restored.edit({ op: 'forget', id: view.history[0].id, revision: view.revision })
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ ...legacy, history: [], revision: view.revision + 1 })
  })

  it('keeps one-off instructions out of preferences and comparisons even with a correction in the same sentence', () => {
    const { policy } = setup()
    policy.predicted('a', prompt, actions, 2)
    for (const words of ['Please remember to wait only today', 'No, instead ask the builder, today only',
      'Instead, wait just for today', 'Instead, wait this once']) {
      policy.review('a')
      expect(policy.feedback(words)).toMatch(/No preference/)
    }
    expect(policy.context()).toEqual({ preferences: [], corrections: [] })
  })

  it('applies only the latest correction for the scope, independent of alert timing', async () => {
    const { policy, file } = setup()
    policy.proposed(prompt, actions[0])
    policy.feedback('Instead, ask the lead')
    expect(await policy.choose(prompt, actions)).toBe(2)
    policy.proposed(prompt, actions[2])
    policy.feedback('Instead, investigate')
    expect(await policy.choose(prompt, actions)).toBe(0)
    expect(await policy.choose(prompt, [...actions, 'Investigate'])).toBe(3)
    policy.predicted('same names', prompt, ['Notify now', 'Wait'], 0)
    policy.review('same names')
    policy.feedback('Instead, Wait')
    expect(await policy.rank([prompt, 'Other'])).toBeUndefined()
    expect(await new ChiefPolicy(file).choose(prompt, ['Notify now', 'Wait'])).toBe(1)
    policy.proposed('Alert', 'Notify now')
    policy.feedback('Too early')
    expect(await policy.choose('Alert', ['Notify now', 'Wait'])).toBe(0)
    expect(await policy.rank(['Alert', prompt])).toBe(2)
  })

  it('rejects ambiguous or private choices, bounds held-out records and masks outcomes', async () => {
    const { policy, file } = setup()
    const secret = 'sk-' + 'k'.repeat(35)
    for (const options of [[], ['One'], [...actions, ...actions], ['One', 'one'], [' ', 'Two'],
      [secret, 'Two'], ['One', 'Lamp_hidden'], ['One', 'Two\nThree'], ['One', 'x'.repeat(241)], Array(2)]) {
      expect(await policy.choose(prompt, options)).toBe(0)
      policy.predicted('bad', prompt, options, 0)
    }
    for (const invalid of ['', prompt + ' ' + secret, 'x'.repeat(241)]) {
      expect(await policy.choose(invalid, actions)).toBe(0)
      policy.predicted('bad', invalid, actions, 0)
    }
    for (const chosen of [-1, 1.5, NaN, 3]) policy.predicted('bad', prompt, actions, chosen)
    policy.predicted('', prompt, actions, 0)
    expect(policy.review('')).toBe(false)
    expect(policy.review('bad')).toBe(false)
    policy.record('Unrelated decision')
    for (let i = 0; i < 40; i++) policy.predicted(String(i), prompt, actions, 1)
    expect(policy.view().history.map(h => h.text)).toEqual(['Unrelated decision'])
    expect(policy.review('0')).toBe(false)
    policy.outcome('39', 'Checked ' + secret + ' Lamp_hidden')
    expect(policy.review('39')).toBe(true)
    expect(policy.view().history[0].text).toContain('Checked')
    expect(readFileSync(file, 'utf8')).not.toMatch(/Lamp_hidden|kkkkkk/)
    expect(new ChiefPolicy(file).view()).toEqual(policy.view())
  })
})

it('does not inherit a manual follow-up grant for proactive test help', async () => {
  const {file} = setup()
  writeFileSync(file, JSON.stringify({ version:1, revision:4, modes:{alerts:'ask',followups:'act',replies:'ask'},
    preferences:[],history:[] }),{mode:0o600})
  const restored = new ChiefPolicy(file)
  expect(restored.mode('followups')).toBe('act')
  expect(restored.mode('testHelp')).toBe('ask')
  const allow = { op:'mode', category:'testHelp', mode:'act', revision:4 } as const
  expect(await policyRequest(async()=>restored,allow)).toMatchObject({ok:true,chief:{modes:{testHelp:'act'}}})
  const after = new ChiefPolicy(file)
  expect(after.mode('testHelp')).toBe('act')
  expect(after.edit({...allow,mode:'ask',revision:5})).toMatchObject({ok:true,chief:{modes:{testHelp:'ask',followups:'act'}}})
  expect(await policyRequest(async()=>after,allow)).toEqual({error:'CHIEF_CHANGED'})
})

it('answers a read-only question about verified help across restarts and never trains on the receipt',()=>{
  const {file,policy}=setup()
  const agent={id:'a',machineId:'m',name:'Display'}
  const actions=['Request a progress check','Ask the owner']
  const question='What did you do while I slept?'
  vi.useFakeTimers()
  try{
    policy.predicted('one','The same check failed twice.',actions,0)
    expect(policy.activities(question,[agent])).toMatch(/no .*recorded/i)
    policy.delivered('none',agent,false)
    policy.delivered('one',agent,false)
    policy.delivered('one',agent,false)
    expect(policy.view().history).toHaveLength(1)
    expect(policy.activities('What did the team ship overnight?',[agent])).toBeUndefined()
    expect(policy.activities(question,[agent])).toMatch(/Display.*awaiting/i)
    expect(policy.activities(question,[{...agent,machineId:'other'}])).not.toMatch(/Display/)
    expect(policy.activities(question,[agent,agent])).not.toMatch(/Display/)
    expect(policy.activities(question,[{...agent,name:'New owner'}])).not.toMatch(/New owner/)
    expect(policy.examples()).toEqual([])
    policy.outcome('one','Rerun passed 20 of 20.')
    const after=new ChiefPolicy(file)
    expect(after.activities('What did you handle overnight?',[agent])).toMatch(/Display.*20 of 20/)
    expect(after.examples()).toEqual([])
    expect(readFileSync(file,'utf8')).not.toContain('Display')
    vi.advanceTimersByTime(12*3600_000+1)
    expect(after.activities(question,[agent])).toMatch(/no .*recorded/i)
    expect(after.activities('Who did you help?',[agent])).toContain('20 of 20')
    after.edit({op:'forget',id:after.view().history[0].id,revision:after.view().revision})
    expect(after.activities('Who did you help?',[agent])).toMatch(/no .*recorded/i)
  }finally{vi.useRealTimers()}
})

it('summarizes separate actions by acceptance time, without exposing a queued worker’s private label', () => {
  const { policy } = setup()
  vi.useFakeTimers()
  try {
    const workers = [
      { id:'a', machineId:'desk', name:'Wake' },
      { id:'b', machineId:'remote', name:'private@example.invalid' },
    ]
    for (const w of workers) {
      policy.predicted(w.id, 'A check is failing.', ['Compare settings and rerun', 'Ask the owner'], 0)
      policy.delivered(w.id, w, w.id === 'b')
      vi.advanceTimersByTime(400)
    }
    policy.outcome('a', 'Rerun passed 20 of 20.')
    const latest = policy.activities('Who did you help last night?', workers)
    expect(latest).toMatch(/2 follow-ups.*queued a request for the worker to compare settings and rerun/)
    expect(latest).not.toMatch(/Wake|example|passed/)
    expect(policy.examples()).toEqual([])
  } finally { vi.useRealTimers() }
})
