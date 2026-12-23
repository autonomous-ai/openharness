import { describe, expect, it } from 'vitest'
import { PRODUCT_USAGE_ACCOUNT_CHANGE_METRICS, PRODUCT_USAGE_ACCOUNT_STATUS_METRICS } from './productUsageContract.js'
import { SERVICE_METRICS } from './serviceMetrics.js'

describe('SERVICE_METRICS', () => {
  it('lets Agent Messages count its sends, shows and key commands across the account, and their refusals', () => {
    // core.count counts no name outside this set, and Agent Messages counts these on the computer that asked
    // (docs/plans/2026-12-10-account-agent-messages-plan.md, Task 15).
    for (const name of ['agent_messages_sent_across_tabs', 'agent_messages_show_by_name', 'agent_keys_sent_across_tabs',
      'agent_keys_refused_busy',
      ...['unknown', 'ambiguous', 'other_account', 'not_yours', 'too_old'].map(reason => `agent_messages_refused_${reason}`)]) {
      expect(SERVICE_METRICS.has(name), name).toBe(true)
    }
    // Gone with the tab leader (#5165): the contract names them no more, so no service counts them.
    for (const name of ['agent_keys_refused_not_leader', 'agent_keys_refused_leads_tab']) expect(SERVICE_METRICS.has(name), name).toBe(false)
    // Gone with Hachi (#5466): no service counts a Hachi name.
    expect([...SERVICE_METRICS].filter(name => name.includes('hachi'))).toEqual([])
  })

  it('lets the accounts service count its switches, and a stop with another account offered or every one at its limit', () => {
    // It counts through core.count from its own process (#5661): a name outside the set is refused.
    for (const name of ['account_switch_claude_tap_done', 'account_switch_codex_agent_went_back',
      'account_switch_claude_auto_server_refused', 'account_offered_claude', 'account_offered_codex',
      'account_all_limited_claude', 'account_all_limited_codex']) {
      expect(SERVICE_METRICS.has(name), name).toBe(true)
    }
    expect(SERVICE_METRICS.has('account_switch_claude_tap_other')).toBe(false)
  })

  it('lets it count each Codex switch that went back by why, and no other why (#5900)', () => {
    for (const name of ['account_codex_went_back_active_writer', 'account_codex_went_back_account_check', 'account_codex_went_back_launch']) {
      expect(SERVICE_METRICS.has(name), name).toBe(true)
    }
    expect(SERVICE_METRICS.has('account_codex_went_back_other')).toBe(false)
  })

  it('lets the accounts and engine probe services count adds, sign-ins and removals (#5944)', () => {
    // Both count through core.count from their own process: a name outside the set is refused.
    expect(PRODUCT_USAGE_ACCOUNT_CHANGE_METRICS).toHaveLength(26)
    for (const name of PRODUCT_USAGE_ACCOUNT_CHANGE_METRICS) expect(SERVICE_METRICS.has(name), name).toBe(true)
    expect(SERVICE_METRICS.has('account_sign_in_claude_other')).toBe(false)
  })

  it('lets the services that ask Codex for its status count a run Harness ended (#5995)', () => {
    // The accounts, the engine probe and Change agent count it through core.count from their own process.
    expect(PRODUCT_USAGE_ACCOUNT_STATUS_METRICS).toEqual(['account_status_codex_ended_by_harness'])
    expect(SERVICE_METRICS.has('account_status_codex_ended_by_harness')).toBe(true)
    expect(SERVICE_METRICS.has('account_status_claude_ended_by_harness')).toBe(false)
  })

  it('a workspaces process may count its clones', () => {
    // The clone registry counts through core.count from its own process (#5664): a name outside the set is refused.
    for (const name of ['clone_ok_5m_to_15m', 'clone_failed_host_key', 'clone_started', 'clone_joined']) expect(SERVICE_METRICS.has(name), name).toBe(true)
  })
})
