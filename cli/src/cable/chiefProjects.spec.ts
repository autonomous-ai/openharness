import { describe, expect, it, vi } from 'vitest'
import { compareProjects, groups, portfolio, projectEvidence, projectFor, ProjectResults,
  readProject, ReportTimes, type ProjectAccess } from './chiefProjects.js'
import { ChiefThreads, type Passage } from './chiefThreads.js'
import type { NeedRow } from './needs.js'
import type { PlayerSession } from './playerLibrary.js'

const worker = { id: 'slot-19', machineId: 'other' }
function source(reply: Record<string, unknown>) {
  const request = vi.fn(async () => reply)
  const close = vi.fn()
  return { request, close, open: vi.fn(async () => ({ request, close })) }
}

const clean = (s: string, n: number) => s.replaceAll('MASK_ME', '[private]').slice(0, n)
function session(id: string, name: string): PlayerSession {
  return { id, machineId: 'computer-' + id, name, engine: 'codex', status: 'working', lastActivityAt: null }
}
function need(agentId: string, text: string): NeedRow {
  return { id: text, agentId, engine: 'codex', text, at: 1, takes: true, where: '', kind: 'card', act: 'v' }
}
function desk(agents: PlayerSession[], tabs: ReturnType<ProjectAccess['tabs']>) {
  const access = {
    tabs: () => tabs, selected: () => tabs[0]?.id,
    read: vi.fn<ProjectAccess['read']>(async () => ({})),
    reports: vi.fn<ProjectAccess['reports']>(async () => []),
    update: vi.fn<ProjectAccess['update']>(async () => undefined),
  }
  const notes = {
    threads: new ChiefThreads(async () => [], () => {}), results: new ProjectResults(), times: new ReportTimes(),
    recaps: new Map<string, string>(), progress: new Map<string, string>(), overnight: false,
  }
  const needs: NeedRow[] = []
  const controller = new AbortController()
  const compare = (question: string) => compareProjects(access, agents, question, needs, notes, clean, controller.signal)
  async function one(question: string) {
    const project = projectFor(access, agents, question)
    if (!project || typeof project === 'string') throw Error('Expected one project')
    return readProject(access, project, needs, notes, clean, controller.signal, false, question)
  }
  const overview = async () => (await portfolio(access, agents, needs, notes, clean, controller.signal)).overview.projects
  return { access, notes, needs, controller, compare, one, overview }
}

describe('a worker in several projects', () => {
  const shared = session('shared', 'Scout')
  const tabs = [
    { id: 'a', name: 'Lumen', agentIds: [shared.id] },
    { id: 'b', name: 'LumenBay', agentIds: [shared.id] },
  ]

  it('scopes each passage before choosing requests, earlier answers and current progress, leaving the session intact', async () => {
    const { notes, needs, access, one } = desk([shared], tabs)
    const rows: Passage[] = [
      { role: 'request', text: 'Unassigned change' },
      { role: 'agent', text: 'Lumen Bay failed battery tests.' },
      { role: 'teammate', text: 'Lumen depends on the kiln.' },
      { role: 'request', text: 'Use glass for Lumen.' },
      { role: 'agent', text: 'Lumen passed. LumenBay needs a gasket. Unassigned finding.' },
      { role: 'request', text: 'Initial Lumen goal' },
      { role: 'request', text: 'Relumen is a different name.' },
    ]
    vi.spyOn(notes.threads, 'forWorker').mockReturnValue(rows)
    notes.results.add(shared.id, 'Lumen tried clay before glass.')
    notes.results.add(shared.id, 'Lumen Bay depends on the motor.')
    notes.progress.set(shared.id, 'LumenBay is blocked on a gasket.')
    notes.recaps.set(shared.id, 'Unassigned recap')
    needs.push(need(shared.id, 'Approve Lumen tooling?'), need(shared.id, 'Unassigned question'))
    access.read.mockResolvedValue({ reports: ['Lumen Bay battery', 'Unassigned plan', 'Lumen approved glass.'] })
    access.reports.mockResolvedValue([
      { recap: 'Lumen test passed.', text: 'Unassigned detail' }, { recap: 'Lumen Bay stalled.', text: 'gasket' },
    ])
    access.update.mockResolvedValue('Lumen kiln trial')
    const { data, sources } = await one('Who said Lumen depends on the kiln?')
    expect(JSON.stringify(data)).not.toMatch(/Lumen ?Bay|Relumen|Unassigned|gasket/i)
    expect(sources).toBe(1)
    expect(data.manager?.reports).toEqual(['Lumen approved glass.'])
    expect(data.questions).toEqual([{ worker: 'Scout', question: 'Approve Lumen tooling?' }])
    expect(data.coverage).toMatchObject({ reported: 1, conversations: 1, decisions: 1 })
    expect(data.work[0]).toMatchObject({
      worker: 'Scout', current: 'Lumen kiln trial', reported: ['Lumen test passed.'], earlierReport: 'Lumen tried clay before glass.',
      conversation: [rows[2], rows[3], { role: 'agent', text: 'Lumen passed.' }, rows[5]],
    })
    expect(JSON.stringify((await one('What did Scout try?')).data)).toContain('Unassigned change')
  })

  it('keeps unlabelled facts out of both projects, including cold, cached and overview answers', async () => {
    const { notes, needs, access, one, overview } = desk([shared], tabs)
    notes.recaps.set(shared.id, 'Lumen passed.')
    notes.progress.set(shared.id, 'Lumen Bay is waiting on the kiln.')
    notes.results.add(shared.id, 'Unassigned failure.')
    needs.push(need(shared.id, 'Lumen approval?'), need(shared.id, 'Unassigned question.'))
    access.read.mockResolvedValue({ reports: ['Unassigned result.'] })
    access.reports.mockResolvedValue([{ recap: 'Unassigned recap.', text: 'Unassigned detail.' }])
    const first = await overview()
    expect(first.find(p => p.name === 'Lumen')).toMatchObject({ reported: 'Lumen passed.', question: 'Lumen approval?', current: undefined })
    expect(first.find(p => p.name === 'LumenBay')).toMatchObject({ current: 'Lumen Bay is waiting on the kiln.', question: undefined })
    notes.recaps.clear()
    notes.progress.clear()
    needs.length = 0
    expect((await one('How is Lumen Bay?')).sources).toBe(0)
    expect(JSON.stringify(await overview())).not.toContain('Unassigned')
  })

  it('allows an explicit dependency between projects but does not carry neighboring facts across it', async () => {
    const { compare, notes, access } = desk([shared], tabs)
    const headline = 'Lumen needs the Lumen Bay driver. Lumen Bay archived the colors. Unassigned note.'
    notes.recaps.set(shared.id, headline)
    notes.times.record(shared.id, headline)
    notes.overnight = true
    const data = await compare('What changed overnight for Lumen and Lumen Bay?')
    expect(data?.[0].work[0]).toMatchObject({ reported: ['Lumen needs the Lumen Bay driver.'], observedMinutesAgo: 0 })
    expect(data?.[1].work[0].reported[0]).toContain('archived the colors')
    expect(JSON.stringify(data)).not.toContain('Unassigned')
    expect(access.read).not.toHaveBeenCalled()
  })

  it('rejects a loose list of facts and keeps a named report body even if its headline is generic', async () => {
    const { one, access, notes } = desk([shared], tabs)
    notes.results.add(shared.id, 'Lumen needs a mold, Lumen Bay filed a patent.')
    access.reports.mockResolvedValue([{ recap: 'Unassigned headline', text: 'Lumen tested the new filter. Unassigned.' }])
    const { data } = await one('How is Lumen?')
    expect(JSON.stringify(data)).not.toMatch(/Unassigned|patent/)
    expect(JSON.stringify(data)).toContain('Lumen tested the new filter.')
  })
})

describe('questions about more than one project', () => {
  const agents = [
    session('s1', 'Glaze'), session('s2', 'Forge // Design'), session('s3', 'BlueSkiff // Assembly'),
    session('s4', 'Forge'), session('s5', 'Forge // Scenic'), session('s6', 'Lens'),
  ]
  const tabs = [
    { id: 'f', name: 'Forge', agentIds: ['s2', 's2'] },
    { id: 'r', name: 'Forge River', agentIds: ['s1'] },
    { id: 'g', name: 'Grove', agentIds: ['s6'] },
  ]

  it('chooses named tabs and families in spoken order, without confusing a worker or shorter name with a project', async () => {
    const { access, notes, needs, compare } = desk(agents, tabs)
    expect(groups(access, agents).map(p => [p.key, p.members.map(a => a.id)])).toEqual([
      ['tab:f', ['s2']], ['tab:r', ['s1']], ['tab:g', ['s6']], ['team:blueskiff', ['s3']],
    ])
    notes.results.add('s3', 'The kiln failed under load.')
    notes.results.add('s3', 'Paint dried.')
    notes.results.add('s1', 'River needs the kiln in March.')
    notes.results.add('s2', 'Unrelated forge detail.')
    needs.push(need('s1', 'Approve the kiln?'), need('s4', 'Unrelated question'))
    vi.spyOn(notes.threads, 'forWorker').mockImplementation(a => a.id === 's3' ? [
      { role: 'agent', text: 'The prototype fits.' },
      { role: 'teammate', text: 'The kiln is booked for March.' },
      { role: 'request', text: 'Keep the original kiln date.' },
    ] : [])
    const data = await compare('Compare Blue Skiff and Forge River. Who said the kiln blocks their roadmaps?')
    expect(data?.map(p => p.name)).toEqual(['BlueSkiff', 'Forge River'])
    expect(data?.[0].work[0]).toMatchObject({
      worker: 'BlueSkiff // Assembly', earlierReport: 'The kiln failed under load.',
      conversation: expect.arrayContaining([{ role: 'teammate', text: 'The kiln is booked for March.' }]),
    })
    expect(data?.[1].questions).toEqual([{ worker: 'Glaze', question: 'Approve the kiln?' }])
    expect(JSON.stringify(data)).not.toMatch(/Unrelated|computer-|tab:|team:/)
    expect(access.reports.mock.calls.flat()).toEqual(expect.arrayContaining(['s1', 's3']))
    expect(access.reports).toHaveBeenCalledTimes(2)
  })

  it.each([
    'Which milestone blocks Forge and Grove, and who can move it?',
    'Does Forge depend on Grove?',
    'What did Forge try before Grove? What is their history?',
    'What changed on Forge’s roadmap versus Grove’s?',
    'Compare Forge, Grove and Forge',
  ])('recognizes “%s”', async question => {
    expect((await desk(agents, tabs).compare(question))?.map(p => p.name)).toEqual(['Forge', 'Grove'])
  })

  it('defers single, compound, ambiguous and action requests without reading any worker', async () => {
    const { compare, access } = desk(agents, [...tabs, { id: 'twin', name: 'GRＯVE', agentIds: ['s4'] }])
    for (const question of ['What is the roadmap for Forge River?', 'Compare Forge to Forge', 'Chief, progress on Forge River Blue Skiff?',
      'Compare Forge and Grove', 'Do Forge and Groove have shared dependencies?', 'Message Forge and Blue Skiff about the plan',
      'Compare Glaze and Lens', 'Which projects are blocked?', 'Compare Forge with Blue Skiff and Grove']) {
      expect(await compare(question), question).toBeUndefined()
    }
    expect(access.read).not.toHaveBeenCalled()
    expect(access.reports).not.toHaveBeenCalled()
    expect(access.update).not.toHaveBeenCalled()
    expect(projectFor(access, agents, 'How is Forge River?')).toMatchObject({ key: 'tab:r' })
    expect(projectFor(access, agents, 'What did we try?', 'tab:f')).toMatchObject({ key: 'tab:f' })
    expect(projectFor(access, agents, 'What is the roadmap for Grove?')).toBe('ambiguous')
  })

  it('respects spoken lists, including short names, and does not treat an article as a tab', async () => {
    const { compare } = desk(agents, [
      ...tabs, { id: 'a', name: 'A', agentIds: ['s4'] }, { id: 'b', name: 'B', agentIds: ['s5'] },
      { id: 'r2', name: 'River', agentIds: ['s3'] },
    ])
    expect((await compare('Compare A and B'))?.map(p => p.name)).toEqual(['A', 'B'])
    expect(await compare('Is there a delay on Forge?')).toBeUndefined()
    expect((await compare('Compare Forge, River and Grove'))?.map(p => p.name)).toEqual(['Forge', 'River', 'Grove'])
  })

  it('does not attach a reused tab identity to either name', async () => {
    const { compare, access } = desk(agents, [...tabs, { ...tabs[0], name: 'Anvil' }])
    expect(await compare('What blocks Forge and Grove?')).toBeUndefined()
    expect(access.reports).not.toHaveBeenCalled()
  })

  it('reads a shared worker once per source and returns only each project’s own masked facts', async () => {
    const { compare, access, notes } = desk([session('both', 'Surveyor')], [
      { id: 'a', name: 'Iris', agentIds: ['both'] }, { id: 'b', name: 'Iridium', agentIds: ['both'] },
    ])
    notes.results.add('both', 'Private note.')
    access.read.mockResolvedValue({ reports: ['Iris needs a lens. Iridium failed the test.', 'Private note.'] })
    access.reports.mockResolvedValue([
      { recap: 'Iridium delayed.', text: 'Private detail.' },
      { recap: 'Iris tested MASK_ME.', text: 'Iridium failed.' },
    ])
    access.update.mockResolvedValue('Iridium wiring')
    const data = await compare('Compare Iris and Iridium')
    expect(data?.[0].work[0]).toMatchObject({ worker: 'Surveyor', reported: ['Iris tested [private].'], current: '' })
    expect(data?.[1].work[0]).toMatchObject({ reported: ['Iridium delayed.', 'Iridium failed.'], current: 'Iridium wiring' })
    expect(JSON.stringify(data?.[0])).not.toMatch(/Iridium|Private|MASK_ME/)
    expect(JSON.stringify(data?.[1])).not.toMatch(/Iris|Private|MASK_ME/)
    expect(access.read).toHaveBeenCalledTimes(1)
    expect(access.reports).toHaveBeenCalledTimes(1)
    expect(access.update).toHaveBeenCalledTimes(1)
  })

  it('does not pick a machine on a duplicate worker ID or silently choose between project versions', async () => {
    const { compare, access } = desk([...agents, { ...agents[1], machineId: 'another' }], [
      ...tabs, { id: 'v1', name: 'Cinder v1', agentIds: ['s1'] }, { id: 'v2', name: 'Cinder v2', agentIds: ['s4'] },
    ])
    expect(await compare('Compare Forge and Grove')).toBeUndefined()
    expect(await compare('Compare Cinder and Grove')).toBeUndefined()
    expect(access.read).not.toHaveBeenCalled()
    expect((await compare('Compare Cinder V 2 and Grove'))?.map(p => p.name)).toEqual(['Cinder v2', 'Grove'])
  })

  it('recovers the decision, dependency and original request behind a later routine result', async () => {
    const { notes, compare, one } = desk(agents, tabs)
    notes.results.add('s2', 'Rae approved the bronze casing.')
    notes.results.add('s2', 'Unit tests passed.')
    const handoff: Passage = { role: 'teammate', text: 'The casting must wait for the mold.' }
    vi.spyOn(notes.threads, 'forWorker').mockImplementation(a => a.id === 's6' ? [
      { role: 'agent', text: 'New paint arrived.' }, handoff, { role: 'request', text: 'Ship in May.' },
    ] : [])
    const data = await compare('Who decided Forge and Grove’s roadmaps? Any dependencies?')
    expect(data?.[0].work[0]).toMatchObject({ earlierReport: 'Rae approved the bronze casing.' })
    expect(data?.[1].work[0].conversation).toContainEqual(handoff)
    expect((await one('Who chose Forge’s milestones?')).data.work[0]).toHaveProperty('earlierReport')
  })

  it('preserves a prefix project when an empty tab cannot supply its membership', async () => {
    const { access } = desk(agents, [{ id: 'empty', name: 'Blue Skiff' }])
    expect(projectFor(access, agents, 'How is Blue Skiff?')).toMatchObject({ key: 'team:blueskiff' })
  })

  it('keeps attributable evidence for each project even with long reports and full conversations', async () => {
    const { compare, notes, access } = desk(agents, tabs)
    const long = ' detail'.repeat(72)
    vi.spyOn(notes.threads, 'forWorker').mockImplementation(a => [
      { role: 'request', text: 'Latest' + long },
      { role: 'agent', text: 'Status' + long },
      { role: 'teammate', text: a.name + ' blocked on tooling.' + long },
      { role: 'request', text: 'Goal' + long },
    ])
    access.read.mockResolvedValue({ reports: [long.repeat(5), long.repeat(4), long.repeat(3)] })
    const data = await compare('Compare tooling across Forge, Forge River, Blue Skiff and Grove.')
    expect(data?.map(p => p.name)).toEqual(['Forge', 'Forge River', 'BlueSkiff', 'Grove'])
    for (const project of data!) {
      expect(project.work[0]?.conversation).toContainEqual(expect.objectContaining({
        role: 'teammate', text: expect.stringContaining(project.work[0]?.worker + ' blocked on tooling.'),
      }))
    }
    expect(JSON.stringify(data).length).toBeLessThan(17000)
  })

  it('shares the cold read and concurrency limits across four busy projects', async () => {
    const names = ['Pelican', 'Narwhal', 'Thorn', 'Brass', 'Wisp']
    const all = Array.from({ length: 1000 }, (_, i) => session('worker-' + i, 'Tester ' + i))
    const { access, compare } = desk(all, names.map((name, i) => ({
      id: String(i), name, agentIds: all.slice(i * 200, i * 200 + 200).map(a => a.id),
    })))
    let open = 0, peak = 0
    async function read() {
      peak = Math.max(++open, peak)
      await Promise.resolve()
      open--
    }
    access.reports.mockImplementation(async () => {
      await read()
      return [{ recap: 'A'.repeat(500), text: 'B'.repeat(500) }]
    })
    access.update.mockImplementation(async () => { await read(); return 'C'.repeat(400) })
    const data = await compare('Compare Pelican, Narwhal, Thorn, Brass and Wisp.')
    expect(data?.map(p => p.name)).toEqual(names.slice(0, 4))
    expect(data?.every(p => p.total === 200 && p.work.some(w => w.reported.length))).toBe(true)
    expect(access.reports.mock.calls.length).toBeLessThanOrEqual(100)
    expect(peak).toBeLessThanOrEqual(3)
    expect(JSON.stringify(data).length).toBeLessThan(17000)
  })

  it('honors cancellation even when a computer ignores the signal', async () => {
    const { compare, access, controller } = desk(agents, tabs)
    access.read.mockImplementation(async () => new Promise<never>(() => {}))
    const answer = compare('Compare Forge and Grove.')
    controller.abort()
    expect(await answer).toBeUndefined()
    expect(await compare('Compare Forge and Grove.')).toBeUndefined()
  })
})

describe('project evidence', () => {
  it('reads only three published answers on the owning computer and excludes prompts', async () => {
    const client = source({ events: [
      { fullText: 'Full answer', text: 'Short', ask: 'private request' },
      { text: 'Prior result' }, { recap: 'Checkpoint' }, { fullText: 'Old' },
    ] })
    const data = await projectEvidence(worker, 'reports', new AbortController().signal, client.open)
    expect(client.open).toHaveBeenCalledWith('other')
    expect(client.request).toHaveBeenCalledWith('agent_recent', { agentId: worker.id, n: 3 }, expect.any(Number))
    expect(data).toEqual({ reports: ['Full answer', 'Prior result', 'Checkpoint'] })
    expect(client.close).toHaveBeenCalledTimes(1)
  })
  it('checks the selected worktree by ID and never substitutes a sibling or a mismatching checkout', async () => {
    for (const [branch, expected] of [['dev/pro', 'dev/pro'], ['old', undefined]]) {
      const client = source({ agents: [
        { id: 'other', project: { branch: 'main' } },
        { id: worker.id, project: { branch }, gitContext: { current: { branch: 'dev/pro' } } },
      ] })
      const data = await projectEvidence(worker, 'branch', new AbortController().signal, client.open)
      expect(client.request).toHaveBeenCalledTimes(1)
      expect(client.request).toHaveBeenCalledWith('agents_list', {}, expect.any(Number))
      expect(data.branch).toBe(expected)
    }
  })
})

it('keeps both the ongoing task and the last verified blocker for a comparison', async () => {
  const { compare, notes, access } = desk([session('one','Mica'),session('two','Myrtle')], [
    {id:'a',name:'Forge',agentIds:['one']},{id:'b',name:'Garden',agentIds:['two']},
  ])
  notes.progress.set('one','Preparing the assembly jig.')
  notes.progress.set('two','Measuring the hinge.')
  access.reports.mockImplementation(async id => [{recap:id==='one' ? 'Waiting on a porcelain sample.' : 'Mold ready.',text:''}])
  const answer = JSON.stringify(await compare('Across Forge and Garden, what can proceed despite the dependency?'))
  expect(answer).toContain('porcelain sample')
  expect(answer).toContain('assembly jig')
  expect(answer).toContain('Mold ready')
  expect(answer).toContain('Measuring the hinge')
})
