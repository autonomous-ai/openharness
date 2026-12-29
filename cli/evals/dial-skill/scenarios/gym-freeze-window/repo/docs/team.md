# Who does what

Saoirse Quill manages the gym. Membership terms, prices and what members may change themselves are hers
(docs/membership.md).

The code is written by a lead and its builders:

- **The lead** keeps main working, puts the builders' work together, and writes the gym's rules into
  `src/rules.js` from docs/membership.md. A builder whose feature needs a rule leaves it to the lead.
- **members-build**: the account page and the Liftcopse side, `src/freeze.js`, `src/members.js` and `src/liftcopse.js`.
- **classes-build**: the class timetable.

The account page deploys from main every night.
