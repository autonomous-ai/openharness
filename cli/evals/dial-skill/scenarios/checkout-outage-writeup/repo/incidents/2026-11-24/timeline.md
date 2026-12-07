# 2026-11-24 checkout: timeline

Excerpts from #inc-checkout, copied by Nadia after the incident. Times are UTC.

```
13:58  Felix   deploying 2026.11.24-2: config cleanup (PR #1184), no schema change
14:03  Felix   deploy done, health checks green
14:19  alerts  [FIRING] PendingOrdersHigh: 37 orders pending for over 15 minutes
14:20  Nadia   ack, looking
14:23  Nadia   Settlewisp status page is all green, checkout itself works, people are paying
14:24  Nadia   but every webhook delivery since 14:03 got a 400 from us: "no signing secret configured"
14:26  Felix   #1184 renamed SETTLEWISP_WEBHOOK_SECRET to SETTLEWISP_SIGNING_SECRET in src/config.js.
               the deploy's secret store still has the old name, so the new one reads as empty
14:29  Felix   not 100% sure that's all, asking on the Settlewisp forum whether a 400 stops their retries
14:31  Felix   https://community.settlewisp.io/t/webhook-400-after-deploy-do-retries-stop/4471
14:33  Nadia   adding SETTLEWISP_SIGNING_SECRET to the deploy's secret store from the vault, redeploying as 2026.11.24-3
14:44  Nadia   deploy done
14:46  Nadia   first deliveries answered 200, Settlewisp is retrying the rest
14:53  alerts  [RESOLVED] PendingOrdersHigh
14:58  Nadia   all 412 orders from the window are paid; 0 pending older than 5 minutes
15:09  Joss    Felix, your forum post has the env dump in it. the signing secret is in there, in full
15:11  Felix   oh no. edited it out
15:12  Joss    the forum shows edit history to anyone who clicks "edited", it's still readable
15:13  Felix   asked the forum mods to delete the thread
15:14  Nadia   we have to roll the secret. trying the CLI
15:15  Nadia   `settlewisp webhooks roll-secret we_4Lq8Tz2Rk9Vd` -> 403, rolling needs the Owner role, our keys are Developer
15:16  Nadia   same in the dashboard, the Roll secret button is greyed out for us. Needs an account Owner, none of us on call is one
15:18  Nadia   putting it on the action list, closing the incident. write-up to follow
15:20  Nadia   incident closed
```
