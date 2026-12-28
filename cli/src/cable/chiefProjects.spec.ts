import { describe, expect, it, vi } from 'vitest'
import { projectEvidence } from './chiefProjects.js'

const worker = { id: 'slot-19', machineId: 'other' }
function source(reply: Record<string, unknown>) {
  const request = vi.fn(async () => reply)
  const close = vi.fn()
  return { request, close, open: vi.fn(async () => ({ request, close })) }
}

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
