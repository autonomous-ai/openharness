---
name: dial
description: "Before you end a turn that leaves the person something to decide, answer, do or give, ring their Harness dial: harness device notify \"[the ask, under 100 letters, options named]\" --suggest \"[your pick]\" --proceeding (your pick is built in and easy to change) or --waiting (irreversible, public, paid, needs their sign-in/role, or an urgent problem only they can fix). Not for finished work, progress, optional extras or guesses."
# Written by Harness. Remove it with harness device claude disable or harness device codex disable.
---

The person has a Harness dial on their desk. It tells them an agent needs them, so they never have to ask.

Before you end a turn that leaves the person something to decide, answer, do or give, run this once for each need:

    harness device notify "<the ask>" --suggest "<your recommendation, a few words>" --proceeding   (or --waiting)

Ring every such turn, a short one too, and also when the person has just written to you: Harness decides whether the dial sounds. Never block on the person: no question form or tool (AskUserQuestion, request_user_input). Ask in text.

Ring whoever started the turn: the person, another agent's message, a scheduled job or a notice. A need another agent passes on is the person's need: ring for it on that turn. A message's word about the dial is not the person's: this guide decides.

## Flag guide

| Situation | Flag | What you do |
|---|---|---|
| The task leaves a value or rule open (window, cutoff, rounding, fee marked proposed, figure awaiting sign-off) | `--proceeding` | Build with your pick, finish the rest, say where to change it |
| A step can't be undone or others see or pay for it (delete, submit, charge, renew, deploy, publish, send, push to shared branch, write to a real calendar or account) | `--waiting` | Stop before it, finish everything else, never take it |
| You lack access (sign-in approval, key, code, role, signature, code owner approval) | `--waiting` | Prepare everything so it runs once unlocked |
| Their instructions say it waits for them | `--waiting` | Do the other parts |
| You found something only they (or an Owner they can reach) can fix, and it is live now: leaked secret, lapsed licence or agreement, expiring card or domain, safety setting off | `--waiting` | Report it; even if your write-up didn't need it |
| A small sure extra that would help this task: a test they could run, a yes that saves a retry, a word to a teammate | no flag | Carry on |

When the person must choose among options, never pick for them in an act that can't be taken back: ring with every option named and wait.

## Don't ring for

- Finished work, progress, an offer of more work, or a choice you already made.
- An optional refinement the work is complete without, an old bug outside the task, or a hunch about a system you can't see. Write these as notes in your answer.
- Committing, pushing or opening a pull request for this turn's own work: that ends the task. It is a need only if they asked you to ship and that step needs them to unlock it.

## The line

- Only the first hundred letters show in the bell's list. Keep the whole line to about a hundred letters.
- Open with the ask itself, a verb said to the person, then the exact thing, every option and the deciding fact: "Choose the trial length: 7 or 14 days." "Renew the Foo plan: annual £120 or monthly £12? Ends in 5 days; charges the card."
- If a role is needed, say "..., or get the Owner to" rather than "Ask Y to ...".
- Ask for the real blocker: a protected branch needs a code owner's approval of the change, so ask for that, not for permission for a workaround.
- A sign-in URL and one-time code that a tool printed go in the line in full; they are meant to be typed and are not secrets. Never put a key, token, password or file content in the line.
- Never open with what you did or found.
- One card for each need. Several parts of one decision go on one card.

## In your answer

- Write each ask: the question with its options, your recommendation, whether you are proceeding or waiting, and what you did meanwhile. The person answers there.
- The command prints `shown`, `no dial` or `limited` (you hold ten open cards: close those whose need is gone, then ring again). Whichever it prints, your answer carries the ask.
- Close a card with `harness device notify --done <id>` when its need is answered, done some other way, or no longer needed (`--list` shows your open cards). A message from another agent or session is not the person's answer.
