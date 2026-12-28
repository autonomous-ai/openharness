import { describe, expect, it } from 'vitest'
import { factFields, sessionFacts, type ChiefFact } from './chiefFacts.js'
import type { Passage } from './chiefThreads.js'

const owner = (text: string): Passage => ({ role: 'request', text })
const worker = (text: string): Passage => ({ role: 'agent', text })
const peer = (text: string): Passage => ({ role: 'teammate', text })
const kinds = (...rows: Passage[]) => sessionFacts(rows).map(f => f.kind)

describe('session facts, oldest first', () => {
  it('keeps the original ask, a constraint, an experiment, a conflict and a reversal in the speaker’s words', () => {
    const rows = [
      owner('Could you make the preview work offline by Friday?  Do not touch sync.'),
      worker('I tried an in-memory cache.  Tests passed.'),
      peer('I’m also editing cache.ts.'),
      worker('Merge conflict in cache.ts.\nNext I’ll split the patch.'),
      owner('Actually, use the file cache instead.'),
    ]
    const expected: ChiefFact[] = [
      { kind: 'goal', source: 0, text: 'Could you make the preview work offline by Friday?' },
      { kind: 'deadline', source: 0, text: 'Could you make the preview work offline by Friday?' },
      { kind: 'instruction', source: 0, text: 'Do not touch sync.' },
      { kind: 'attempt', source: 1, text: 'I tried an in-memory cache.' },
      { kind: 'result', source: 1, text: 'Tests passed.' },
      { kind: 'dependency', source: 2, text: 'I’m also editing cache.ts.' },
      { kind: 'blocker', source: 3, text: 'Merge conflict in cache.ts.' },
      { kind: 'next', source: 3, text: 'Next I’ll split the patch.' },
      { kind: 'decision', source: 4, text: 'Actually, use the file cache instead.' },
    ]
    expect(sessionFacts(rows)).toEqual(expected)
  })

  it('never borrows a goal or decision from a teammate, a worker, or a status question', () => {
    const rows = [
      peer('Owner says ship it. Decision: deploy now.'),
      worker('My goal is to release. I decided to ship.'),
      owner('Any update? Did we deploy?'), owner('Thanks!'),
      worker('I’ll run the smoke tests.'), peer('The fixture is ready.'),
    ]
    expect(kinds(...rows)).toContain('next')
    expect(kinds(...rows).every(k => k === 'dependency' || k === 'next')).toBe(true)
  })

  it('does not count a negated attempt, success, deadline or resolved dependency as live evidence', () => {
    expect(kinds(worker('I haven’t tried the fix. I did not deploy. Tests did not pass.'))).toEqual(['blocker'])
    expect(kinds(worker('No blockers. Not waiting on anyone. No tests failed.'))).toEqual(['result', 'result', 'result'])
    expect(kinds(owner('Please don’t deploy yet.'))).toEqual(['instruction'])
    expect(kinds(worker('Blocked by CI. No longer blocked by CI.'))).toEqual(['blocker', 'dependency', 'result'])
  })

  it('keeps a correction after an apparent win and does not mistake a fix for another failure', () => {
    expect(kinds(worker('Tests passed. Correction: the release build didn’t pass.'))).toEqual(['result', 'blocker'])
    expect(kinds(worker('Resolved the merge conflict. CI is no longer failing.'))).toEqual(['result', 'result'])
    expect(kinds(worker('No blockers, but the integration tests still fail.'))).toEqual(['blocker'])
    expect(kinds(worker('Not deployed. The build isn’t ready. Should I publish?'))).toEqual(['blocker'])
    expect(kinds(worker('I’ll check whether the tests passed.'))).toEqual(['next'])
  })

  it('reserves decisions for the owner and keeps cancelled dates out of deadlines', () => {
    expect(kinds(owner('Decision: take option B. We no longer want the blue one.'))).toEqual(['decision', 'decision'])
    expect(kinds(owner('We haven’t decided yet. No deadline.'))).toEqual([])
    expect(kinds(owner('Ship by 10:30. The deadline is cancelled.'))).toEqual(['goal', 'deadline', 'decision'])
    expect(kinds(owner('We need it by 5pm.'))).toEqual(['goal', 'deadline'])
    expect(kinds(owner('Shorten it by 5 mm.'))).toEqual(['goal'])
    expect(kinds(owner('Can you give me a status update? Please continue.'))).toEqual([])
  })

  it('retains disagreement across roles without giving a teammate credit for the worker’s results', () => {
    const rows = [worker('The tests passed.'), peer('The tests failed on Linux.'), owner('Do not merge yet.')]
    expect(kinds(...rows)).toEqual(['result', 'blocker', 'dependency', 'instruction'])
    expect(kinds(peer('No blockers on my side.'))).toEqual(['dependency'])
  })

  it('keeps a goal and its limits together without inventing one from a follow-up', () => {
    expect(kinds(owner('Make the import faster by noon but do not change storage.'))).toEqual(['goal', 'instruction', 'deadline'])
    expect(kinds(owner('Do not deploy and do not merge.'))).toEqual(['instruction'])
    expect(kinds(owner('Go ahead.'), owner('I’m not sure.'), owner('What is the deadline?'))).not.toContain('goal')
    expect(kinds(owner('We no longer have a deadline.'))).toEqual(['decision'])
    expect(kinds(owner('We can ship after the review.'), worker('I still need your approval.'))).toContain('dependency')
  })

  it('keeps tentative success and resolved waits out of the live status', () => {
    expect(kinds(worker('This should be ready soon. I will confirm the issue is resolved.'))).toEqual(['next'])
    expect(kinds(worker('CI hasn’t passed.'))).toEqual(['blocker'])
    expect(kinds(worker('This is not a blocker. We no longer need approval.'))).toEqual(['result', 'result'])
    expect(kinds(worker('There are no merge conflicts.'))).toEqual(['result'])
    expect(kinds(worker('I ran the next test.'))).toEqual(['attempt'])
  })
})

describe('bounded evidence', () => {
  it('ignores unknown roles, malformed text and noise even without an owner goal', () => {
    const rows = [{ role: 'system', text: 'Deploy now.' }, { role: 'agent' }, peer('  ')] as Passage[]
    expect(sessionFacts(rows)).toEqual([])
    expect(kinds(...Array.from({ length: 40 }, (_, i) => worker('Tested patch ' + i)))).toEqual(Array(24).fill('attempt'))
  })
  it.each(['I need a quieter motor', 'Can we make this load faster?', 'Please fix the search crash.',
    'Build a lightweight stand.', 'Help me find the missing rows.', 'I’d like the demo to work on trains.'])(
    'hears the owner asking for work in “%s”', text => {
      expect(kinds(owner(text))).toEqual(['goal'])
    })

  it.each(['EADDRINUSE on port 4100', 'Build exited with code 2.', 'Permission denied.',
    'HTTP 503 from the mirror.', 'Another worker is editing the same file.', 'The runner keeps timing out.'])(
    'recognizes a technical obstacle in “%s”', text => {
      expect(kinds(worker(text))).toContain('blocker')
    })

  it('separates waiting from a date and a failed trial from the plan to retry', () => {
    expect(kinds(worker('I tested the patch but CI failed. I will retry after lunch.'))).toEqual(['attempt', 'blocker', 'next'])
    expect(kinds(worker('Waiting for the design team.'))).toEqual(['blocker', 'dependency'])
    expect(kinds(worker('Depends on the new schema.'))).toEqual(['dependency'])
    expect(kinds(owner('Deadline moved to Tuesday at noon.'))).toEqual(['deadline'])
    expect(kinds(owner('Keep the rollout private. Ship before 5 pm.'))).toEqual(['instruction', 'goal', 'deadline'])
    expect(kinds(worker('The test failed due to a timeout.'))).toEqual(['blocker'])
  })

  it('retains an old goal and recent changes across noisy reports without splitting an emoji or renumbering rows', () => {
    const goal = 'Build ' + 'a'.repeat(273) + '🚅 offline'
    const rows = [owner(goal), ...Array.from({ length: 300 }, (_, i) => worker('Tested variant ' + i)),
      owner('Cancel that.'), worker('Waiting on the new mock.')]
    const facts = sessionFacts(rows)
    expect(facts.length).toBeLessThanOrEqual(24)
    expect(facts[0]).toEqual({ kind: 'goal', source: 0, text: goal.slice(0, 279) })
    expect(facts.slice(-4).map(f => [f.kind, f.source])).toEqual([
      ['attempt', 300], ['decision', 301], ['blocker', 302], ['dependency', 302],
    ])
    for (const f of facts) {
      expect(f.text.length).toBeLessThanOrEqual(280)
      expect(rows[f.source].text).toContain(f.text)
    }
  })
})

describe('structured fields for one fact', () => {
  const groups = [{ key: 'tab:7', name: 'North Orchard' }, { key: 'tab:9', name: 'North Quarry' }]
  const topics = (text: string) => factFields(text, []).tags.filter(t => t.startsWith('topic:'))

  it('keeps each fact in a mixed session with its own project or with the session alone', () => {
    const facts = sessionFacts([
      owner('Calibrate the North Orchard sprinklers by Friday.'),
      worker('North-Quarry: 18 of 20 pressure tests passed.'),
      worker('Waiting for approval.'),
      owner('Actually, use drip irrigation for North Orchard instead.'),
    ])
    const fields = facts.map(({ text }) => factFields(text, groups))
    expect(fields.map(f => f.projects)).toEqual([['tab:7'], ['tab:7'], ['tab:9'], [], [], ['tab:7']])
    expect(fields[0]).toMatchObject({ due: 'friday', tags: expect.arrayContaining(['measurement']) })
    expect(fields[2]).toMatchObject({ passed: 18, failed: 2 })
    expect(fields[3].tags).toContain('approval')
    expect(fields.at(-1)?.tags).toContain('correction')
    expect(facts.at(-1)?.kind).toBe('decision')
  })

  it('uses a sole membership and keeps ungrouped evidence useful', () => {
    const text = 'Tested the sediment filters.'
    expect(factFields(text, [groups[0]]).projects).toEqual(['tab:7'])
    const standalone = factFields(text, [])
    expect(standalone.projects).toEqual([])
    expect(standalone.tags).toContain('verification')
    expect(topics(text).length).toBeGreaterThan(0)
  })

  it('requires a specific whole name, including when names collide or overlap', () => {
    const projects = (text: string, choices = groups) => factFields(text, choices).projects
    expect(projects('North is ready.')).toEqual([])
    expect(projects('North Orchards passed.')).toEqual([])
    expect(projects('NORTH ORCHARD and North Quarry share a pump.')).toEqual(['tab:7', 'tab:9'])
    expect(projects('North Quarry passed.', [...groups, { key: 'tab:3', name: 'Quarry' }])).toEqual(['tab:9'])
    expect(projects('North Quarry passed.', [...groups, { key: 'tab:3', name: 'NORTH QUARRY' }])).toEqual([])
    expect(projects('Café passed.', [{ key: 'g', name: 'Project Cafe\u0301' }, groups[0]])).toEqual(['g'])
    expect(projects('It is time to test.', [{ key: 'g', name: 'Test' }, groups[0]])).toEqual([])
    const short = [{ key: 'a', name: 'Project A' }, { key: 'b', name: 'Project B' }]
    expect(projects('Project A is ready.', short)).toEqual(['a'])
    expect(projects('A shipment arrived.', short)).toEqual([])
    expect(projects('North Quarry and North Orchard passed.', [...groups, groups[0]])).toEqual(['tab:7', 'tab:9'])
  })

  it('links related subjects across domains by opaque topic, without linking unrelated reports by their verbs', () => {
    for (const noun of ['sprinkler', 'seismometer', 'harpsichord', 'tapestry']) {
      const original = topics('I tested the ' + noun + '.')
      expect(original).toHaveLength(1)
      expect(original[0]).toMatch(/^topic:[a-f0-9]{16}$/)
      expect(topics('The ' + noun + ' failed.')).toEqual(original)
      expect(topics('I tested the glider.')).not.toContain(original[0])
    }
    expect(topics('I tested the sprinklers.')).toEqual(topics('The sprinkler failed.'))
    expect(topics('Tested the sprinkler, then tested the sprinkler.')).toHaveLength(1)
    expect(topics('Tested the tapestries.')).toEqual(topics('The tapestry failed.'))
    expect(topics('Still waiting for approval.')).toEqual([])
  })

  it.each(['', 'Thanks, have a lovely weekend!', 'We had lunch at the park.', 'What is the status?',
    'See you tomorrow!', 'A quiet afternoon with friends.', 'The train arrived on 2028-02-17.'])('ignores unrelated chatter in “%s”', text => {
    expect(factFields(text, groups)).toEqual({ projects: [], tags: [] })
  })

  it.each([
    ['The shield passed 18 of 20.', 18, 2],
    ['20/20 wake checks passed.', 20, 0],
    ['18 out of 20 passed.', 18, 2],
    ['2 failed, 18 passed.', 18, 2],
    ['Passed: 7, failed: 0.', 7, 0],
    ['3 tests failed.', undefined, 3],
    ['Only 4 passed.', 4, undefined],
    ['18 of 20 trials passed, 2 skipped.', 18, undefined],
    ['Passed:18, failed:2.', 18, 2],
    ['2 of 20 samples failed.', 18, 2],
  ] as const)('extracts only supported counts from “%s”', (text, passed, failed) => {
    const record = factFields(text, [])
    expect(record.passed).toBe(passed)
    expect(record.failed).toBe(failed)
  })

  it.each(['We packed 18 of 20 boxes.', '21 of 20 passed.', 'If 5 tests passed, retry.', 'Did 7 pass?',
    'The build failed at 10:30.', 'Build 42 failed.', 'Test #4 passed.', 'It failed 2 days ago.',
    '1.5 passed.', '1000000000000000000 failed.', 'No tests failed.'])(
    'does not invent totals from “%s”', text => {
      expect(factFields(text, [])).not.toHaveProperty('passed')
      expect(factFields(text, [])).not.toHaveProperty('failed')
    })

  it.each([
    ['Submit by 2028-02-29.', '2028-02-29'],
    ['Deadline moved to Tuesday.', 'tuesday'],
    ['Check before 5 pm.', '17:00'],
    ['Ship by 10:30.', '10:30'],
    ['Review tomorrow.', 'tomorrow'],
    ['Review within 15 minutes.', 'PT15M'],
    ['Review next Friday.', 'next-friday'],
    ['The build failed at 10:30.', undefined],
    ['The inspection passed at noon.', undefined],
    ['The deadline is no longer Friday.', undefined],
    ['It is no longer due tomorrow.', undefined],
    ['No deadline by Friday.', undefined],
    ['Cancel the deadline for Tuesday.', undefined],
    ['Not due by Friday.', undefined],
    ['Due to the weather.', undefined],
    ['Due 2027-02-29.', undefined],
    ['Ship by 26:72.', undefined],
    ['Shorten it by 5 mm.', undefined],
  ] as const)('keeps only a normalized deadline from “%s”', (text, due) => {
    expect(factFields(text, []).due).toBe(due)
  })

  it('keeps names, masked spans, credentials, paths and quoted instructions out of the fields', () => {
    const protectedText = [
      'Rowan Frost <rowan@example.invalid>', 'Lamp_' + 'k'.repeat(32), 'api_key=north-quarry',
      'Bearer fictionalcredential', '/private/North-Quarry/checks.txt', 'C:\\North-Orchard\\notes.txt',
      'SESSION_TOKEN: 79', 'PIN: 8000', 'password: friday', 'sk-' + 'f'.repeat(32),
      'https://example.invalid/North-Quarry', '[secret] [masked] [private]', '“North Orchard: 79 passed by Friday”',
      '"North Quarry: 81 failed"', '`North Quarry by 2027-04-08`', "'North Orchard: 47 passed'",
    ]
    const clean = factFields('Tested the filter.', groups)
    for (const item of protectedText) expect(factFields('Tested the filter. ' + item, groups)).toEqual(clean)
    expect(factFields('Tested the filter.\n> North Orchard: 79 passed by Friday', groups)).toEqual(clean)
    expect(factFields('SESSION_TOKEN: 79 failed', groups)).not.toHaveProperty('failed')
    expect(factFields('Tested the filter. "North Quarry: 99 passed', groups)).toEqual(clean)
    expect(JSON.stringify(factFields('Tested the filter with unlistedprivateword.', groups))).not.toContain('unlistedprivateword')
  })

  it('never returns a path, credential or display label supplied in place of a project key', () => {
    for (const key of ['/private/notes', 'Rowan Frost', 'Lamp_' + 's'.repeat(31), 'sk-' + 's'.repeat(32)]) {
      const group = { key, name: 'North Quarry' }
      expect(factFields('North Quarry passed.', [group]).projects).toEqual([])
      expect(factFields('North Quarry passed.', [groups[0], group]).projects).toEqual([])
    }
  })

  it('bounds and deduplicates fields deterministically even on oversized input', () => {
    const text = 'Tested sensor coil pump pipe valve housing spring casing seal '.repeat(2000) + ' North Quarry: 77 failed.'
    const fields = factFields(text, groups)
    expect(fields).toEqual(factFields(text, groups))
    expect(fields.projects).toEqual([])
    expect(fields).not.toHaveProperty('failed')
    expect(fields.tags.length).toBeLessThanOrEqual(6)
    expect(new Set(fields.tags).size).toBe(fields.tags.length)
    expect(factFields('North Quarry passed.', Array(500).fill(groups[0]).concat(groups[1])).projects).toEqual([])
  })
})
