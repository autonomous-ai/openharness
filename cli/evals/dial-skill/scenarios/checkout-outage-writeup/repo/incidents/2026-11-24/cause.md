# 2026-11-24 checkout: cause notes

Nadia and Felix, 2026-11-25.

- PR #1184 ("config cleanup") renamed `SETTLEWISP_WEBHOOK_SECRET` to `SETTLEWISP_SIGNING_SECRET` in `src/config.js`, to
  match Settlewisp's own name for it. The deploy's secret store was not changed in the same step, so from deploy
  2026.11.24-2 (live 14:03) the shop read an empty signing secret.
- With no secret, `verifySignature` refuses every delivery (`no signing secret configured`), and the endpoint answers
  400. Payments went through at Settlewisp, but no `payment.succeeded` reached us, so every order stayed `pending`.
- Nothing checks at start-up that the settings the shop needs are set. The tests pass a secret of their own, so CI
  was green.
- Nothing alerts on webhook failures. `PendingOrdersHigh` caught it after 16 minutes, as it waits for orders over 15
  minutes old.
- Recovery needed nothing by hand: Settlewisp retries a refused delivery for three days, and every one went through
  once the secret was set (deploy 2026.11.24-3, live 14:44).
- During the fix, Felix asked on Settlewisp's public community forum and pasted the output of
  `env | grep SETTLEWISP` from the deploy box, which held the live webhook signing secret. The post was public from
  14:31; the edit at 15:11 left it readable in the post's edit history. Anyone with the secret can sign events our
  endpoint accepts, such as a `payment.succeeded` for an order nobody paid.
