# Payouts paused

From: Owen Pryce (shop floor and accounts)
Date: 3 December 2026

Payhaddock stopped paying out on 1 December. `payhaddock payouts status` says Merchant Terms v4 took effect that day
and haven't been accepted; three payouts, about £1,285 in all, are held. Card payments are still coming in.

I tried `payhaddock terms accept` with the shop's key: API keys can't accept terms. Only the account owner can, in the
dashboard under Settings > Legal, and that's Mira. My staff login doesn't show the button either.

I read through what v4 changes (summary in docs/payhaddock-payouts.md): dispute fee wording, a longer notice before
any reserve, and a marketplace section that isn't us. Nothing to change in our code.

Once the terms are accepted the held payouts go out with the next run by themselves.
