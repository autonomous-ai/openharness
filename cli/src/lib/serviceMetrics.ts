/**
 * The counters a daemon service in its own process may hand the core to count (core/agentQueries.ts `count`), from the
 * names the contract declares (lib/productUsageContract.ts): the agent browser's, which its process counts, and Agent
 * Messages' `harness keys` commands, sent and refused, and its sends, shows and key commands across the account and
 * their refusals, which it counts through its own link (core/messagesLink.ts `count`), and the workspaces' clones, which
 * their process counts (core/workspacesLink.ts `count`), and the account switches, adds and removals, which the accounts
 * service counts, and the engine sign-ins, which the engine probe service counts, and a Codex status run Harness ended,
 * which the accounts, the engine probe and Change agent count. Kept here, not in the contract: the contract is the
 * backend's vocabulary, byte for byte (backend/src/lib/productUsage.test.ts), and which of its names a daemon service may
 * count is the daemon's own rule.
 */
import { PRODUCT_USAGE_ACCOUNT_CHANGE_METRICS, PRODUCT_USAGE_ACCOUNT_METRICS, PRODUCT_USAGE_ACCOUNT_STATUS_METRICS,
  PRODUCT_USAGE_AGENT_BROWSER_METRICS, PRODUCT_USAGE_AGENT_KEYS_METRICS, PRODUCT_USAGE_AGENT_MESSAGES_METRICS,
  PRODUCT_USAGE_CLONE_METRICS } from './productUsageContract.js'

/** Every counter a service may hand the core: no other name is counted. */
export const SERVICE_METRICS: ReadonlySet<string> = new Set<string>([...PRODUCT_USAGE_AGENT_BROWSER_METRICS,
  ...PRODUCT_USAGE_AGENT_KEYS_METRICS, ...PRODUCT_USAGE_AGENT_MESSAGES_METRICS, ...PRODUCT_USAGE_CLONE_METRICS,
  ...PRODUCT_USAGE_ACCOUNT_METRICS, ...PRODUCT_USAGE_ACCOUNT_CHANGE_METRICS, ...PRODUCT_USAGE_ACCOUNT_STATUS_METRICS])
