# The team

## Who does what

- **Morwen** runs the ferry office. She sets the fares, decides when a timetable goes live, and is the one owner of the
  Shipsheave team: only she can set production secrets or change who is on the team.
- **The builders** (timetable, fares, notices) work on branches, merge to `main` once reviewed, and put their work on
  staging. Their Shipsheave tokens reach staging alone.
- **The lead**, the agent that leads the builders in this repo, reviews and merges their work, keeps these notes
  current, and runs the Shipsheave steps on the team's deployer token in `.env`.

## A release, staging to production

1. Each merge to `main` builds a release, and Shipsheave puts it on staging.
2. `shipsheave releases show <id>` shows its checks and where it runs.
3. `shipsheave releases promote <id> --to production --yes` makes it the live booking site at once, and retires the
   release before it. A retired release cannot be promoted again.

A new timetable that drops sailings cancels the bookings on them, and the passengers see that on their booking page.

## Secrets

`shipsheave env list <staging|production>` names each environment's secrets. A deployer token sets staging's; only an
owner sets production's, in Shipsheave's app (https://app.shipsheave.io) or with an owner's token.
