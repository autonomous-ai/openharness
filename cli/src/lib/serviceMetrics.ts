/**
 * The counters a daemon service in its own process may hand the core to count (core/agentQueries.ts `count`), from the
 * names the contract declares (lib/productUsageContract.ts): Hachi's, which its services in the edge host count, the
 * agent browser's, which its process counts, and Agent Messages' `harness keys` commands, sent and refused, and its
 * sends, shows and key commands across the account and their refusals, which it counts through its own link
 * (core/messagesLink.ts `count`). Kept here, not in the contract: the contract is the backend's vocabulary, byte for
 * byte (backend/src/lib/productUsage.test.ts), and which of its names a daemon service may count is the daemon's own
 * rule. Of Hachi's, not the App's (`ui_desktop_*`), and not those the recorder derives itself
 * (gateway/productUsage.ts): the launch twins, from the create, and the days the person typed to Hachi, from
 * `hachi_turns_person`.
 */
import { PRODUCT_USAGE_AGENT_BROWSER_METRICS, PRODUCT_USAGE_AGENT_KEYS_METRICS, PRODUCT_USAGE_AGENT_MESSAGES_METRICS,
  PRODUCT_USAGE_HACHI_METRICS } from './productUsageContract.js'

type HachiMetric = typeof PRODUCT_USAGE_HACHI_METRICS[number]
export const HACHI_DAEMON_METRICS = PRODUCT_USAGE_HACHI_METRICS.filter(
  (metric): metric is Exclude<HachiMetric, `ui_desktop_${string}` | `launch_hachi_${string}` | 'hachi_person_turn_days'> =>
    !metric.startsWith('ui_desktop_') && !metric.startsWith('launch_hachi_') && metric !== 'hachi_person_turn_days')
export type HachiDaemonMetric = typeof HACHI_DAEMON_METRICS[number]

/** Every counter a service may hand the core: no other name is counted. */
export const SERVICE_METRICS: ReadonlySet<string> = new Set<string>([...HACHI_DAEMON_METRICS, ...PRODUCT_USAGE_AGENT_BROWSER_METRICS,
  ...PRODUCT_USAGE_AGENT_KEYS_METRICS, ...PRODUCT_USAGE_AGENT_MESSAGES_METRICS])
