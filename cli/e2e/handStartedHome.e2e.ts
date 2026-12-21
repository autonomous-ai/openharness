/**
 * A Claude Code the person starts by hand in a Harness terminal, on an account of their own (`CLAUDE_CONFIG_DIR=<folder>
 * claude`), comes back in that account when it is resumed or restarted (#5751): its row names no home, so the home is the
 * one its conversation is in. A Codex started so is not here: its row learns its CODEX_HOME from the rollout its process
 * holds open. On the real daemon with the fake engines; every account is made up.
 */
import { realpathSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, onTestFailed } from 'vitest'
import { AccountAgent, AccountsDaemon, type Json } from './harness/accounts.js'
import { until } from './harness/daemon.js'

let on: AccountsDaemon | undefined

/** One daemon for all, and a new one after a test that failed: what it left is nobody else's. */
beforeEach(async () => {
  on ??= await AccountsDaemon.start()
  const from = on.d.log().length, { d } = on
  onTestFailed(() => {
    console.log(`---- daemon log\n${d.log().slice(from).split('\n').slice(-160).join('\n')}\n---- hooks\n${d.hookLog().split('\n').slice(-30).join('\n')}`)
  })
}, 120_000)
afterEach(async ({ task }) => {
  const last = on
  if (task.result?.state !== 'fail') {
    try { return await last?.clear() } catch (error) { await gone(); throw error }
  }
  await gone()
  async function gone(): Promise<void> {
    on = undefined
    await last?.close()
  }
})
afterAll(async () => { await on?.close() })

/** A Claude Code typed by hand on an account the person added, which nothing but its conversation places there. The account's
 *  folder is one Harness made, as every account is (#5844): its projects are System default's by a link, so the conversation's
 *  real path is under System default's, and only its text names the account. */
async function typedOnAccount(): Promise<{ agent: AccountAgent; before: Json }> {
  // One of Harness's own ran on that account before: its hooks are in the folder, and the daemon knows it.
  const a = await on!.account('claude', { byHarness: true })
  await AccountAgent.begin(on!, a)
  const agent = await AccountAgent.typed(on!, a), before = await agent.row()
  expect(before).toMatchObject({ engine: 'claude', claudeHome: null })
  expect(agent.transcript(a)).toBeDefined()
  expect(realpathSync(join(a.files, 'projects'))).toBe(realpathSync(on!.d.env.CLAUDE_PROJECTS_DIR!))
  return { agent, before }
}

/** On the same conversation in its own account, which it goes on in, and the row names that account. */
async function goesOnInItsAccount(agent: AccountAgent, before: Json): Promise<void> {
  expect(await agent.row()).toMatchObject({ id: agent.id, sessionId: before.sessionId, status: 'active', claudeHome: agent.a.home })
  expect(agent.engines()).toHaveLength(1)
  await agent.turn('after it came back')
  expect(['before the limit', 'after it came back'].map((text) => agent.said(agent.a, text))).toEqual([1, 1])
}

describe('claude started by hand on an account of its own', () => {
  it('stopped and resumed: it opens in that account, on its conversation', async () => {
    const { agent, before } = await typedOnAccount(), { d, client } = on!
    const stopped = await client.request('agent_delete', { agentId: agent.id }, 60_000)
    expect(stopped.error, JSON.stringify(stopped)).toBeUndefined()
    await until('the harness to stop', async () => (await agent.row())?.status === 'stopped' || null, 45_000, 100)
    const from = d.log().length
    const resumed = await client.request('agent_resume', { agentId: agent.id }, 90_000)
    expect(resumed.error, JSON.stringify(resumed)).toBeUndefined()
    await agent.bound(from)
    await goesOnInItsAccount(agent, before)
  })

  it('restarted: it comes back in that account, on its conversation', async () => {
    const { agent, before } = await typedOnAccount(), { d, client } = on!
    const from = d.log().length
    const restarted = await client.request('agent_restart', { agentId: agent.id }, 90_000)
    expect(restarted.error, JSON.stringify(restarted)).toBeUndefined()
    await agent.bound(from)
    await goesOnInItsAccount(agent, before)
  })
})
