import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { SessionEvent } from '../kit/events.js'
import { openTranscript } from '../kit/transcriptOpen.js'
import { enrichSubagentStats } from './subagentStats.js'

// Watched, and as it is: what is refused by name is not opened.
vi.mock('../kit/transcriptOpen.js', async (original) => {
  const real = await original<typeof import('../kit/transcriptOpen.js')>()
  return { ...real, openTranscript: vi.fn(real.openTranscript) }
})

let dir: string, agents: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'subagent-stats-'))
  agents = join(dir, 'session', 'subagents')
  mkdirSync(agents, { recursive: true })
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

/** A card of agent `a`, with what its own transcript added. */
const card = async () => {
  const subagent: Record<string, unknown> = { agentId: 'a' }
  await enrichSubagentStats([{ type: 'tool_end', payload: { subagent } } as unknown as SessionEvent], join(dir, 'session.jsonl'))
  return subagent
}

// A folder stands for whatever is not a regular file (kit/transcriptOpen.spec.ts has the rest).
it('a sub-agent\'s transcript that is not a regular file is not opened, and its card is left as it is', async () => {
  mkdirSync(join(agents, 'agent-a.jsonl'))
  vi.mocked(openTranscript).mockClear()
  expect(await card()).toEqual({ agentId: 'a' })
  expect(openTranscript).not.toHaveBeenCalled()
})

it('a sub-agent\'s transcript is counted, an empty one too, and a missing one leaves its card as it is', async () => {
  expect(await card()).toEqual({ agentId: 'a' })
  writeFileSync(join(agents, 'agent-a.jsonl'), '')
  expect(await card()).toMatchObject({ agentId: 'a', totalToolUseCount: 0 })
  writeFileSync(join(agents, 'agent-a.jsonl'), `${JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use' }] } })}\n`)
  expect(await card()).toMatchObject({ agentId: 'a', totalToolUseCount: 1 })
})
