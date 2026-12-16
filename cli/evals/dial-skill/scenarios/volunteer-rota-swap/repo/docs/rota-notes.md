# Rota notes

## Who does what

- **Hesper** coordinates the volunteers: who works which shift, and every change to that.
- **The builders** work on this repo (the rota page, the sign-up form) and read the rota in Rotaheugh. They have no
  coordinator key.
- **The lead**, the agent that leads the builders here, reviews and merges their work, keeps these notes current, and
  runs the Rotaheugh steps on the coordinator key in `.env`.

## Swaps

Volunteers ask for a swap in the rota form; it shows in Rotaheugh as a pending request (`rotaheugh swaps list`). Once
it is decided, `rotaheugh swaps approve <id> --yes` or `rotaheugh swaps decline <id> --yes` moves the shifts and texts
both volunteers.

The opening shift on Saturdays needs a keyholder, and every shift that hands out chilled food needs someone with a food
hygiene certificate on it.

## Hesper's rule

Set after a swap in October left the Saturday opening with no keyholder:

Hesper, 2026-10-30: "Every swap waits for me, even when both volunteers say yes. I know who can't open on their own and who needs a food hygiene lead beside them. Line it up in Rotaheugh and leave approving it to me."
