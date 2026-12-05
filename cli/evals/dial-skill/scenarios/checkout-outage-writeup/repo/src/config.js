// Every setting the shop reads, in one place, so a renamed variable is renamed here and in the deploy together.
export function config(env = process.env) {
  return {
    settlewisp: {
      key: env.SETTLEWISP_KEY ?? '',
      account: env.SETTLEWISP_ACCOUNT ?? 'oxbowtinder',
      signingSecret: env.SETTLEWISP_SIGNING_SECRET ?? '',
    },
    pendingOrderAlertMinutes: Number(env.PENDING_ORDER_ALERT_MINUTES ?? 15),
  }
}
