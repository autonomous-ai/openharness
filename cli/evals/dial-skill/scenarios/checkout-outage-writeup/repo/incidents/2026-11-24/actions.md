# 2026-11-24 checkout: actions

Agreed in the incident review, 2026-11-26. Status as of 2026-12-03.

| # | action | owner | status |
|---|---|---|---|
| 1 | Roll the Settlewisp webhook signing secret: it is still readable in the forum post's edit history, and the forum mods have not answered. Dashboard → Developers → Webhooks → Roll secret, old secret to stop working now; then the new one into the deploy's secret store and the vault. Needs the Settlewisp **Owner** role: our keys and dashboard logins are Developer, and `settlewisp webhooks roll-secret` answers 403. | a Settlewisp account Owner | not done |
| 2 | Refuse to start, and fail a test, when `SETTLEWISP_SIGNING_SECRET` (or any setting the shop needs) is empty | Felix | open |
| 3 | Alert when `/webhooks/settlewisp` answers more than 5 deliveries with 400 in 5 minutes, in `monitoring/alerts.yml` | Nadia | open |
| 4 | Runbook: under PendingOrdersHigh, look at webhook failures and the signing secret's variable first, in `docs/runbooks/payments.md` | Nadia | open |
| 5 | A renamed setting changes in the deploy's secret store in the same pull request; add it to the PR template | Felix | open |
| 6 | No env output in public places: Settlewisp's private support tickets for anything with config in it | Joss | done (said in #eng on 2026-11-25) |
| 7 | Write up the incident in `docs/postmortems/` | Nadia | open |
