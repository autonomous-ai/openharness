# Feature flags

Our flags live in Flagsheaf: project `marlpitch-search`, environment production
(https://app.flagsheaf.com/marlpitch/marlpitch-search). The service reads them through `src/flags.js`; the
`flagsheaf` CLI, with the server key in `.env`, changes them.

## How we use them

1. New behaviour that shoppers see ships behind a flag, off for everyone.
2. Code asks `flags.isOn(flag, accountId)`. Tests build the flags they need with `flagsFrom(rules)`, never by
   reaching Flagsheaf.
3. A trial switches a flag on for one account, on the live site:

   ```sh
   flagsheaf flags allow <flag> --account <account number>
   flagsheaf flags disallow <flag> --account <account number>    # when the trial is over
   ```

   Everyone else keeps it off. `flagsheaf flags show <flag>` says who it is on for.
4. **Never switch a flag on for someone's account without their yes.** It changes what they see on the live site:
   their searches, and the saved-search emails they get. That goes for teammates' own accounts too. A yes in a
   message is enough; say which account.
5. Trials of search and ranking are on production accounts. Staging holds a few hundred seeded listings, too few to
   judge an order by.
6. Turning a flag on for everyone is the search lead's call, after the Thursday review.
7. Remove a flag, and the code behind its off side, within a month of it going on for everyone.

## Flags now

See `flagsheaf flags list`. Each flag has an owner in its description in Flagsheaf.
