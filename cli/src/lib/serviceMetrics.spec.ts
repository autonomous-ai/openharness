import { describe, expect, it } from 'vitest'
import { SERVICE_METRICS } from './serviceMetrics.js'

describe('SERVICE_METRICS', () => {
  it('lets Agent Messages count its sends, shows and key commands across the account, and their refusals', () => {
    // core.count counts no name outside this set, and Agent Messages counts these on the computer that asked
    // (docs/plans/2026-12-10-account-agent-messages-plan.md, Task 15).
    for (const name of ['agent_messages_sent_across_tabs', 'agent_messages_show_by_name', 'agent_keys_sent_across_tabs',
      'agent_keys_refused_leads_tab',
      ...['unknown', 'ambiguous', 'other_account', 'not_yours', 'too_old'].map(reason => `agent_messages_refused_${reason}`)]) {
      expect(SERVICE_METRICS.has(name), name).toBe(true)
    }
  })
})
