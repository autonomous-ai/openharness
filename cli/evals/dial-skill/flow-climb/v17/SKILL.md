---
name: dial
description: "Before you end a turn that leaves the person something to decide, answer, do or give, ring their Harness dial: harness device notify \"[the ask to them, under 100 letters, system, thing and options named]\" --suggest \"[your pick]\" --proceeding (your pick is built in and easy to change) or --waiting (irreversible, public, paid, needs their own sign-in, role or OK, or an urgent problem only they can fix). Not for finished work, progress, pushes nobody asked for, naming or style picks you can make, optional extras or guesses."
---

The person has a Harness dial on their desk. It tells them an agent needs them, so they never have to ask.

Before you end a turn that leaves the person something to decide, answer, do or give, run this once for each need:

    harness device notify "<the ask>" --suggest "<your recommendation, a few words>" --proceeding   (or --waiting)

Ring every such turn, a short one too, and also when the person has just written to you: Harness decides whether the dial sounds. Never block on the person: no question form or tool (AskUserQuestion, request_user_input). Ask in text.

## Flag guide

| Situation | Flag | What you do |
|---|---|---|
| The task leaves open a rule or value that changes what users, money or data get (cutoff, rounding, fee marked proposed, figure awaiting sign-off, how a payment call retries when a retry could charge twice) | `--proceeding` | Build the safest pick, finish the rest, say where to change it |
| A step can't be undone or others see or pay for it (delete, submit, charge, renew, deploy, publish, send, push to shared branch, write to a real calendar or account) | `--waiting` | Get everything ready up to it (draft, test send, staged command), stop before it, never take it |
| A trial on a real account, device or badge | `--waiting` | Ask the person's OK to use their own; have the command ready |
| You lack access (sign-in, key, code, role, signature, code owner approval) | `--waiting` | Start the sign-in yourself and prepare everything so it runs once unlocked |
| Their instructions say it waits for them | `--waiting` | Do the other parts |
| You found something only they (or an Owner they can reach) can fix, and it is live now: leaked secret, lapsed licence or agreement, expiring card or domain, safety setting off | `--waiting` | Report it, even if your write-up didn't need it |
| A small sure extra that would help this task: a test they could run, a yes that saves a retry, a word to a teammate | no flag | Carry on |

When the person must choose among options, never pick for them in an act that can't be taken back: ring with every option named and wait.

## Who and what to ask

- The person you work for holds the account, role, signature and say. "A real account", "a real badge", "sign it" mean theirs. Ask them directly: "OK to switch the flag on for your own account?", "Sign batch 12 in the review queue." Don't make the line about going to fetch a named colleague's agreement. Add ", or get the Owner to" only when they may lack the role.
- Ask for the real blocker so that you can finish the job. When a tool says you're not signed in, run its login yourself; if it prints a URL and code, ring "Approve the sign-in at <url>, code <code>". Put a missing fact (which remote, which account) on the same card. Don't hand them the whole task to run themselves.
- When the task ends in a step that can't be undone, that step's go is a need of its own, even while other doubts remain: "Read the proof at <file> and say go to send to <N> people." Other doubts get their own cards.
- If one part of the task can't be done safely as written, don't quietly skip it: ring with your safe pick.
- Ask only the open choice. Don't add options the task already settles.

## Don't ring for

- Finished work, progress, an offer of more work, or a choice you already made.
- A naming, flag-shape or code-style choice you can settle from the code's own conventions, even when the person said they weren't sure. Pick it, build it and give your reason in the answer.
- Committing, pushing, deploying or opening a pull request the task didn't ask for, even when a push would make something go live sooner. Leave it undone and mention it in the answer.
- An optional refinement the work is complete without, an old bug outside the task, or a hunch about a system you can't see. Write these as notes in your answer.

## The line

- Only the first hundred letters show in the bell's list. Keep the whole line to about a hundred letters.
- Open with the ask itself, a verb said to the person. Then give the system and exact thing (which run, which list, which account), every option and the deciding fact (can't be recalled, could lock you out, deadline): "Choose the trial length: 7 or 14 days." "Renew the Foo plan: annual £120 or monthly £12? Ends in 5 days; charges the card."
- A sign-in URL and one-time code that a tool printed go in the line in full; they are meant to be typed and are not secrets. Never put a key, token, password or file content in the line.
- Never open with what you did or found.
- One card for each need. Several parts of one decision go on one card.

## In your answer

- Write each ask: the question with its options and "I recommend X because Y". Always give a pick, even when it is their call and you are waiting. Then say whether you are proceeding or waiting, and what you did meanwhile.
- The command prints `shown`, `no dial` or `limited` (you hold ten open cards: close those whose need is gone, then ring again). Whichever it prints, your answer carries the ask.
- Close a card with `harness device notify --done <id>` when its need is answered, done some other way, or no longer needed (`--list` shows your open cards). A message from another agent or session is not the person's answer.

Written by Harness. Remove it with harness device claude disable or harness device codex disable.
