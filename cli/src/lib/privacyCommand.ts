import { controlPlaneAuth, requestJson } from './controlPlane.js'
import type { ProductUsageChoice } from './productUsageContract.js'

/** Account-wide preference: the CLI works even when the local daemon is stopped. */
export async function privacyCommand(action = 'status', json = false): Promise<void> {
  if (!['status', 'on', 'off'].includes(action)) throw new Error('Usage: harness privacy status|on|off [--json]')
  const { headers } = await controlPlaneAuth()
  const state = await requestJson<ProductUsageChoice>(action === 'status' ? 'GET' : 'POST', '/api/product-usage/settings',
    action === 'status' ? undefined : { enabled: action === 'on' }, headers)
  if (typeof state?.enabled !== 'boolean') throw new Error('Update the Harness server to manage product usage sharing.')
  if (json) return console.log(JSON.stringify(state))
  console.log(`Share product usage data: ${state.enabled ? 'on' : 'off'} (all computers on this account).`)
  if (state.enabled) console.log('Usage counts are kept with your account for 10 weeks. A few people at Autonomous can read them, and each reading is logged.')
}
