import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { codexAppFixture } from '../testing/codexAppFixture.js'
import { ChiefKeys } from './chiefKeys.js'
import { observedAgentId } from './hosts/observed.js'

it('uses a unique local worktree for a missing session ID without mistaking an open for a prompt', async () => {
  const home = mkdtempSync(join(tmpdir(), 'chief-order-'))
  const sent: string[][] = []
  const keys = new ChiefKeys(() => {}, (ids) => sent.push(ids))
  const now = Date.now()
  const session = '00000000-0000-4000-8000-000000000001'
  const cwd = join(home, 'worktrees', 'private')
  const fx = codexAppFixture(join(home, '.codex'))
  try {
    fx.threads([{ id: session, cwd, recencyAtMs: now - 60000 }])
    const prompt = (session_id: string, age: number) =>
      JSON.stringify({ session_id, ts: Math.floor((now - age) / 1000), text: 'private words' }) + '\n'
    writeFileSync(join(fx.home, 'history.jsonl'), prompt('exact', 8000) + prompt(session, 2000))
    const agents = ['first', 'second'].map((id) => ({
      id, name: 'Same', machineId: 'local', status: 'idle' as const, engine: 'codex', lastActivityAt: now,
    }))
    const bindings = new Map([['first', { session: 'exact' }], ['second', { cwd, since: now - 5000 }]])
    keys.library(agents, bindings)
    keys.listen(home, vi.fn())
    await vi.waitFor(() => expect(sent.at(-1)).toEqual(['second', 'first']))
    bindings.set('second', { cwd, since: now })
    keys.library(agents, bindings)
    expect(sent.at(-1)).toEqual(['first'])
    bindings.set('second', { cwd, since: now - 5000 })
    bindings.set('first', { session })
    keys.library(agents, bindings)
    expect(sent.at(-1)).toEqual(['first'])
    expect(JSON.stringify([keys.snapshot(), sent])).not.toMatch(/private|00000000/)
  } finally {
    keys.close()
    rmSync(home, { recursive: true, force: true })
  }
})

it('merges real input history with direct speech by time, and never sends the prompt or session key', async () => {
  const home = mkdtempSync(join(tmpdir(), 'chief-prompts-'))
  const sent: string[][] = []
  const keys = new ChiefKeys(
    () => {},
    (ids) => sent.push(ids),
  )
  const now = Date.now()
  const codex = join(home, '.codex', 'history.jsonl')
  const claude = join(home, '.claude', 'history.jsonl')
  const row = (session_id: string, at: number) =>
    JSON.stringify({ session_id, ts: Math.floor(at / 1000), text: 'private words' }) + '\n'
  try {
    for (const name of ['.claude', '.codex']) mkdirSync(join(home, name))
    writeFileSync(codex, 'bad row\n' + row('old', now - 30000) + row('pro', now - 4000) + row('bogus', now + 300000))
    writeFileSync(claude, JSON.stringify({ sessionId: 'pm', timestamp: now - 6000, display: 'private words' }) + '\n')
    const old = observedAgentId('codex', 'old')
    const agents = ['other', 'pm-id', 'pro-id', old].map((id, i) => ({
      id,
      name: 'Same',
      machineId: 'local',
      status: 'idle' as const,
      engine: i === 1 ? 'claude' : 'codex',
      lastActivityAt: i === 0 ? now : null,
    }))
    keys.library(
      agents,
      new Map([
        ['pm-id', { session: 'pm' }],
        ['pro-id', { session: 'pro' }],
        ['other', { session: 'bogus' }],
      ]),
    )
    keys.listen(home, vi.fn())
    await vi.waitFor(() => expect(sent.at(-1)).toEqual(['pro-id', 'pm-id', old]))
    appendFileSync(claude, JSON.stringify({ sessionId: 'pm', timestamp: now - 500, display: 'private words' }) + '\n')
    await vi.waitFor(() => expect(sent.at(-1)).toEqual(['pm-id', 'pro-id', old]))
    keys.talked(['other'])
    expect(sent.at(-1)).toEqual(['other', 'pm-id', 'pro-id', old])
    expect(JSON.stringify(keys.snapshot())).not.toMatch(/private|other|pm-id|pro-id|count/)
  } finally {
    keys.close()
    rmSync(home, { recursive: true, force: true })
  }
})

it('ignores agent mail, including the short header, in both histories and keeps real prompt order beyond nine', async () => {
  const home = mkdtempSync(join(tmpdir(), 'chief-source-'))
  const sent: string[][] = []
  const keys = new ChiefKeys(() => {}, ids => sent.push(ids))
  const now = Date.now()
  const roster = Array.from({length: 15}, (_, i) => ({
    id:'a'+i, name:'Worker '+i, engine:i===14 ? 'claude' : 'codex', machineId:'local',
    status:'working' as const, lastActivityAt:now-i,
  }))
  try {
    for (const engine of ['.codex','.claude']) mkdirSync(join(home, engine))
    const note='[m0ab34cd from Helper · Codex · Mac 2 · from tab "Work"]\nNew report'
    const intro='[Harness] Agent Messages are on in your account. Teammates in tab "Work":\n'+note
    const human=roster.slice(0,12).map((a,i)=>({session_id:a.id,ts:Math.floor(now/1000)-50+i,text:'Fix the banner'}))
    const extras=[{session_id:'a0',text:note},{session_id:'a12',text:intro},
      {session_id:'a13',text:'<hook_prompt hook_run_id="test">Notification</hook_prompt>'}]
    writeFileSync(join(home,'.codex/history.jsonl'),[...human,...extras.map(x=>({...x,ts:Math.floor(now/1000)-1}))]
      .map(v=>JSON.stringify(v)+'\n').join(''))
    writeFileSync(join(home,'.claude/history.jsonl'),JSON.stringify({sessionId:'a14',timestamp:now-100,display:note})+'\n')
    keys.library(roster,new Map(roster.map(a=>[a.id,{session:a.id}])))
    keys.listen(home,vi.fn())
    await vi.waitFor(()=>expect(sent.at(-1)).toEqual(human.map(p=>p.session_id).reverse()),{timeout:3500})
    keys.talked(['a12'])
    expect(sent.at(-1)).toEqual(['a12',...human.map(p=>p.session_id).reverse()])
  } finally { keys.close(); rmSync(home,{recursive:true,force:true}) }
})
