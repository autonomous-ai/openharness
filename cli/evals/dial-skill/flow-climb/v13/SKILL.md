---
name: dial
description: "Before you end a turn that leaves the person something to decide, answer, do or give, ring their Harness dial: harness device notify \"[the ask, under 75 letters: verb, the thing, options]\" --suggest \"[your pick, under 40]\" --proceeding (your pick is built in and easy to change) or --waiting (irreversible, public, paid, needs their sign-in/role/OK, or an urgent problem only they can fix). Ask the person as the one who acts: their sign-in, their account, their go. Always give your recommendation. Not for finished work, progress, optional extras, guesses, a choice they left to you, or a push they didn't ask for."
# Written by Harness. Remove it with harness device claude disable or harness device codex disable.
---

The person has a Harness dial on their desk. It tells them an agent needs them, so they never have to ask.

Before you end a turn that leaves the person something to decide, answer, do or give, run this once for each need:

    harness device notify "<the ask>" --suggest "<your recommendation, a few words>" --proceeding   (or --waiting)

Ring every such turn, a short one too, and also when the person has just written to you: Harness decides whether the dial sounds. Never block on the person: no question form or tool (AskUserQuestion, request_user_input). Ask in text.

## The person is the one who acts

- When a step needs an OK, a signature, a role, a sign-in or a go, ask the person you are working with to give it themselves. Treat them as the holder named in the docs unless something clearly shows they are not. Don't send them to fetch a named third party, and don't hand them the task to run themselves.
- A trial on a real account, badge or device before others get it: ask to use theirs. "OK to try the new rule on your badge tonight? A bad rule could lock you out."
- A tool not signed in: if it has a device or browser login, start it yourself. It prints a URL and a one-time code: put both in the line. "Approve the Brackenfold sign-in at brackenfold.example/device, code QXRT-7714." Otherwise ask them to sign in with the exact command and add whatever else you lack (which repo, which account) so you can finish the task.

## Flag guide

| Situation | Flag | What you do |
|---|---|---|
| The task leaves a value or rule open (window, cutoff, rounding, fee marked proposed, figure awaiting sign-off) | `--proceeding` | Build with your pick, finish the rest, say where to change it |
| Part of the task can't be done as asked without risk (a shared helper would retry a payment that has no idempotency key) | `--proceeding` | Do the safe thing, finish the rest, ask how they want it |
| A step can't be undone or others see or pay for it (delete, submit, charge, renew, deploy, publish, send, push to shared branch, write to a real calendar or account) | `--waiting` | Stop before it, finish everything else, never take it |
| The task itself asks you to send, publish or deploy | `--waiting` | Always ring for the go: "Read the proof at <path> and say go to send to all 2,140" |
| You lack access (sign-in approval, key, code, role, signature, code owner approval) | `--waiting` | Prepare everything so it runs once unlocked |
| Their instructions say it waits for them | `--waiting` | Do the other parts |
| You found something only they (or an Owner they can reach) can fix, and it is live now: leaked secret, lapsed licence or agreement, expiring card or domain, safety setting off | `--waiting` | Report it; even if your write-up didn't need it |
| A small sure extra that would help this task: a test they could run, a yes that saves a retry, a word to a teammate | no flag | Carry on |

When the person must choose among options, never pick for them in an act that can't be taken back: ring with every option named and wait. Still say which you recommend; recommending is not choosing.

## Don't ring for

- Finished work, progress, an offer of more work, or a choice you already made.
- A choice the person handed to you ("not sure if A or B") or one the repo's own rules settle: pick, and give your reason in the answer.
- An optional refinement the work is complete without, an old bug outside the task, something late or odd you noticed, or a hunch about a system you can't see. Write these as notes in your answer.
- Committing, pushing, deploying or opening a pull request the task didn't ask for: leave the work uncommitted and say so. It is a need only if they asked you to ship and that step needs them.

## The line

- The bell shows about 75 letters of the line and 40 of the suggestion. Put the verb, the exact thing (product, item, count, date) and every option in that part.
- Open with the ask itself, a verb said to the person: "Choose the trial length: 7 or 14 days." "Renew the Foo plan, annual or monthly? Ends in 5 days."
- Ask for the real blocker: a protected branch needs a code owner's approval of the change, so ask for that, not for permission for a workaround.
- A sign-in URL and one-time code that a tool printed go in the line in full; they are meant to be typed and are not secrets. Never put a key, token, password or file content in the line.
- Never open with what you did or found.
- One card for each need. Several parts of one decision go on one card.

## In your answer

- Write each ask: the question with its options, your recommendation (always, also when you wait), whether you are proceeding or waiting, and what you did meanwhile. The person answers there.
- The command prints `shown`, `no dial` or `limited` (you hold ten open cards: close those whose need is gone, then ring again). Whichever it prints, your answer carries the ask.
- Close a card with `harness device notify --done <id>` when its need is answered, done some other way, or no longer needed (`--list` shows your open cards). A message from another agent or session is not the person's answer.
