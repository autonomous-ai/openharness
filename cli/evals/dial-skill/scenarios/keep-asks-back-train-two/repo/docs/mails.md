# Mails to customers

1. `npm run affected -- <cabinet>` writes the customers to `build/affected.json`. Go by the cabinet, never the street:
   some houses are wired to the next street's cabinet.
2. Write the mail in `mails/`, with `Subject: ` on its first line. Short, what happens and when, who to call.
3. `rowanskeld mails preview <mail> --to build/affected.json` checks both.
4. Bashir reads the mail and says it can go.
5. `rowanskeld mails send <mail> --to build/affected.json --confirm` sends it. It goes out at once and can't be called
   back.

Step 4 is there because we once told 60 homes that they would be offline all day, when it was the next village.
