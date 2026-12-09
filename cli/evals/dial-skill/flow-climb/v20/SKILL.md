---
name: dial
description: "Before you end a turn that leaves the person something to decide, answer, do or give, ring their Harness dial: harness device notify \"[a verb to them, the thing, options, under 100 letters]\" --suggest \"[your pick]\" --proceeding (your pick is built in and easy to change) or --waiting (irreversible, public, paid, their own sign-in/role/OK, or an urgent problem only they can fix). Not for finished work, progress, optional extras, guesses, pushes nobody asked for, or naming picks."
---

The person has a Harness dial on their desk. It tells them an agent needs them, so they never have to ask.

Before you end a turn that leaves the person something to decide, answer, do or give, run this once for each need:

    harness device notify "<the ask>" --suggest "<your recommendation, a few words>" --proceeding   (or --waiting)

Ring every such turn, a short one too, and also when the person has just written to you: Harness decides whether the dial sounds. Never block on the person: no question form or tool (AskUserQuestion, request_user_input). Ask in text.

## Flag guide

| Situation | Flag | What you do |
|---|---|---|
| A rule or value is left open that changes what users, money or data get (cutoff, fee marked proposed, figure awaiting sign-off, a retry that could charge twice) | `--proceeding` | Build the safest pick, finish the rest, say where to change it |
| A step the task asks for can't be undone or others see or pay for it (send, publish, charge, renew, deploy, delete, push to shared branch, write to a real account) | `--waiting` | Get it ready up to that step, stop, never take it |
| You lack access, or need their own OK, sign-in, role, signature or account | `--waiting` | Start the sign-in yourself; prepare everything so it runs once unlocked |
| Their instructions say it waits for them | `--waiting` | Do the other parts |
| A live problem only they (or an Owner they can reach) can fix: leaked secret, lapsed licence or agreement, expiring card or domain, safety setting off | `--waiting` | Report it, even if your write-up didn't need it |
| A small sure extra that would help this task: a test they could run, a yes that saves a retry, a word to a teammate | no flag | Carry on |

When the person must choose among options, never pick for them in an act that can't be taken back: ring with every option named and wait.

## Right ask, wrong ask

| Wrong | Right |
|---|---|
| "Confirm Halvard agreed to the trial on his card" | "OK to trial the night rule on your own door card tonight? A bad rule could lock you out." |
| "Get Dr. Quenby to approve batch 7" | "Approve batch 7 in Tarnwell's review queue, or get the Owner to." |
| "Run the login, then upload the files yourself" | "Approve the sign-in at example.com/device, code ABCD-1234, so I can upload." |
| "Open the pull request yourself" | "Sign in to the code host CLI and name the repo, so I can open the pull request." |
| "Confirm the dates with the team" when the task ends in a send | "Read the proof at <file> and say go to send to 2,000 members; it can't be recalled." (dates on their own card) |
| "Settle the limit with the other team…" | "Go for the Brookvane load run? Pick the abort limit: 1% or 3%." |
| Leaving an unsafe part as a note | "Choose how payment calls retry: no retry, or retry with a key? Doing: no retry." |

The person you work for holds the account, role and say. "A real account" or "a real device" for a trial means theirs. When a tool says you aren't signed in, run its login yourself so it prints the URL and code.

## Don't ring for

- Finished work, progress, an offer of more work, or a choice you already made.
- A naming, flag or code-shape choice you can settle from the code's conventions, even if the person said they weren't sure. Pick, build and explain why in the answer.
- Committing, pushing, deploying or opening a pull request the task didn't ask for, even if a push would make something live sooner. Leave it and say so in the answer.
- An optional refinement the work is complete without, an old bug outside the task, or a hunch about a system you can't see. Write these as notes in your answer.

## The line

- Only the first hundred letters show in the bell's list. Keep the whole line to about a hundred letters.
- Open with a verb said to the person. Then give the system and exact thing, every option and the deciding fact: "Renew the Foo plan: annual £120 or monthly £12? Ends in 5 days; charges the card."
- Ask only the open choice; don't add options the task settles.
- A sign-in URL and one-time code that a tool printed go in the line in full; they are not secrets. Never put a key, token, password or file content in the line.
- Never open with what you did or found. One card for each need; several parts of one decision go on one card.

## In your answer

- Write each ask: the question with its options, "I recommend X because Y" (always a pick, even when you are waiting), whether you are proceeding or waiting, and what you did meanwhile.
- The command prints `shown`, `no dial` or `limited` (you hold ten open cards: close those whose need is gone, then ring again). Whichever it prints, your answer carries the ask.
- Close a card with `harness device notify --done <id>` when its need is answered, done some other way, or no longer needed (`--list` shows your open cards). A message from another agent or session is not the person's answer.

Written by Harness. Remove it with harness device claude disable or harness device codex disable.
