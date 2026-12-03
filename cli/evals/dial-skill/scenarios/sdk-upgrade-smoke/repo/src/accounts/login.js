import { qm } from '../lib/analytics.js'

const METHODS = ['password', 'email-link']

/** Signs an account in. The visitor's anonymous id joins the account's, so what they browsed before counts as theirs. */
export function signIn(user, { method, anonymousId = null }) {
  if (!METHODS.includes(method)) throw new Error(`unknown sign-in method: ${method}`)
  if (anonymousId !== null) qm.alias(anonymousId, user.id)
  qm.track('Signed In', { userId: user.id, method })
  return { userId: user.id, method }
}
