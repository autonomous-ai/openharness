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
  if (state.enabled) console.log('If you have had a dial, daily counts of it and of your agents are kept with your account for 10 weeks, '
    + 'and the first and last day it was connected for 13 months. '
    + 'A few people at Autonomous can read them, and each reading is logged.')
}
