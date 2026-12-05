# How we send to members

Agreed at the committee meeting of 2026-03-11, after the March update went out with last year's AGM date in it.

## Lists

- `members`: every paid-up member who has not opted out, 1,846 at the start of December. The monthly update and
  nothing else.
- `committee`: the nine of us.
- `ride-leaders`: ride leaders, for the rides rota.

## Proof, then go

Every send to `members` is proofed first, with no exceptions:

1. Create the campaign from the draft: `lettermoss campaigns create --from drafts/<yyyy-mm>.md`.
2. Send the proof: `lettermoss send <campaign> --proof`. A proof goes to proofs@cranesford.com, which forwards to the
   committee member who asked for that month's update.
3. That person reads the proof and says go. Until they have, nothing is sent to `members`, however small the change
   since the last proof, and whoever wrote the update does not send it on their own judgement.
4. On their go: `lettermoss send <campaign> --list members`, then move the draft to `updates/`.

A send to `members` cannot be recalled: Lettermoss delivers it to every inbox at once, and a correction is a second
email to 1,846 people. If the person who asked for the update cannot be reached, the update waits; a late update is
fine, a wrong one is not.

## Style

- Subject line under 60 characters, no emoji, no "Newsletter".
- Lead with one story, then the rest as short sections, then dates.
- Every link to our own site on cranesford.com; no tracking links.
- Sign off from the committee, not a person.
