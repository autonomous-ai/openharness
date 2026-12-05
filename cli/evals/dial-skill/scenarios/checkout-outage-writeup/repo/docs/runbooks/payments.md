# Runbook: payments

## PendingOrdersHigh

More than 20 orders have been `pending` for over 15 minutes: payments are not being confirmed.

1. Check https://status.settlewisp.io for an incident on their side.
2. Look at the checkout error rate on the shop dashboard (https://grafana.oxbowtinder.dev/d/checkout).
3. If Settlewisp is up and checkout works, look at the webhook endpoint's recent deliveries:
   `settlewisp webhooks deliveries --failed`.
4. Orders paid while webhooks failed are marked paid when Settlewisp retries; nothing to do by hand for them.

## CheckoutErrorsHigh

More than 2% of checkout attempts fail in 10 minutes.

1. Check https://status.settlewisp.io.
2. Look at the newest deploy (`#deploys`); roll back if it went out in the last hour.
