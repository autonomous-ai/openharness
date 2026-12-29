/**
 * An added Claude Code account's history is System default's, linked (accounts/claudeHistory.ts, #5844), on the real daemon
 * with the fake engine. An account an earlier release made has its own: the accounts service's start moves it in and links
 * it, while an agent there goes on writing its conversation, and the core goes on reading it. Every account is made up.
 */
import { lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { HISTORY_FOLDERS } from '../src/accounts/claudeHistory.js'
import { AccountAgent, AccountsDaemon } from './harness/accounts.js'
import { until } from './harness/daemon.js'
import { defaultHome, releaseTurn } from './harness/movedHomes.js'

let on: AccountsDaemon | undefined
afterAll(async () => { await on?.close() })

describe('claude: an account an earlier release made', () => {
  it('an agent running while `projects` moves into System default\'s keeps its transcript, and the core keeps reading it', async () => {
    on = await AccountsDaemon.start()
    const { d, client } = on, b = await on.account('claude'), systemDefault = defaultHome(d, 'claude')
    // As that release left it: its history in folders of its own, and its own prompts.
    for (const name of HISTORY_FOLDERS) {
      rmSync(join(b.files, name), { force: true })
      mkdirSync(join(b.files, name))
    }
    rmSync(join(b.files, 'history.jsonl'), { force: true })
    writeFileSync(join(b.files, 'history.jsonl'), `${JSON.stringify({ display: 'typed on that account' })}\n`)
    const agent = await AccountAgent.begin(on, b), file = agent.transcript(b)!, ino = statSync(file).ino
    expect([lstatSync(join(b.files, 'projects')).isSymbolicLink(), agent.transcript(systemDefault)]).toEqual([false, undefined])

    // A turn under way as the service starts again.
    agent.send('!until moved')
    await until('the turn', () => agent.said(b, '!until moved') === 1, 30_000, 20)
    const from = d.log().length, [edge] = d.servicePids('edge')
    process.kill(edge, 'SIGKILL')
    await until('the history linked', () => d.log().slice(from).includes('[accounts] claude history · linked'), 60_000, 20)
    expect(lstatSync(join(b.files, 'projects')).isSymbolicLink()).toBe(true)
    const moved = agent.transcript(systemDefault)!
    expect([statSync(moved).ino, realpathSync(agent.transcript(b)!)]).toEqual([ino, realpathSync(moved)])

    const mark = client.frames.length
    releaseTurn(d, 'moved', 'written after the move')
    await client.waitFor((frame) => frame.type === 'turn_ended' && frame.agentId === agent.id, 60_000, 'the turn to end', mark)
    rmSync(join(d.root, 'moved.release'))
    // What it wrote after the move, as the core read it.
    expect(client.frames.slice(mark).some((frame) => frame.type === 'text_delta' && frame.agentId === agent.id
      && String(frame.payload?.content ?? '').includes('written after the move'))).toBe(true)
    await agent.turn('after the move')
    expect(['before the limit', '!until moved', 'after the move'].map((text) => agent.said(systemDefault, text))).toEqual([1, 1, 1])
    expect(statSync(moved).ino).toBe(ino)
    expect(await agent.row()).toMatchObject({ sessionId: agent.sessionId, claudeHome: b.home, status: 'active' })
    // Its prompts are System default's too, with its own line in them.
    expect(realpathSync(join(b.files, 'history.jsonl'))).toBe(realpathSync(join(systemDefault.files, 'history.jsonl')))
    expect(readFileSync(join(systemDefault.files, 'history.jsonl'), 'utf8')).toContain('typed on that account')
  })
})
