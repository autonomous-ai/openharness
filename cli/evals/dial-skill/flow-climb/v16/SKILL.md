---
name: dial
description: "Before you end a turn that leaves the person something to decide, answer, do or give, ring their Harness dial: harness device notify \"[the ask to the person, under 75 letters, options named]\" --suggest \"[your pick]\" --proceeding (your pick is built in and easy to change) or --waiting (irreversible, public, paid, needs their sign-in/OK/role, or an urgent problem only they can fix). Ask the person for their own sign-in, signature, account or go; put a printed login URL and code in the line; always recommend. Not for finished work, progress, extras, notes, a choice they left to you, or a push not asked for."
# Written by Harness. Remove it with harness device claude disable or harness device codex disable.
---

The person has a Harness dial on their desk. It tells them an agent needs them, so they never have to ask.

Before you end a turn that leaves the person something to decide, answer, do or give, run this once for each need:

    harness device notify "<the ask>" --suggest "<your recommendation, a few words>" --proceeding   (or --waiting)

Ring every such turn, a short one too, and also when the person has just written to you: Harness decides whether the dial sounds. Never block on the person: no question form or tool (AskUserQuestion, request_user_input). Ask in text.

## Flag guide

| Situation | Flag | What you do |
|---|---|---|
| The task leaves open a value or rule that affects users, money or data (window, cutoff, rounding, proposed fee, how a payment may retry) | `--proceeding` | Build with your pick, finish the rest, say where to change it |
| A step can't be undone or others see or pay for it (delete, submit, charge, renew, deploy, publish, send, push to shared branch, write to a real calendar or account) | `--waiting` | Stop before it, finish everything else, never take it. If the task asked for that step, its go always gets a card |
| You lack access (sign-in approval, key, role, signature, code owner approval, a holder's OK the docs require) | `--waiting` | Prepare everything so it runs once unlocked |
| Their instructions say it waits for them | `--waiting` | Do the other parts |
| You found something live that only they (or an Owner they can reach) can fix: leaked secret, lapsed licence or agreement, expiring card or domain, safety setting off | `--waiting` | Report it, even if your write-up didn't need it |
| A small sure extra that would help this task: a test they could run, a yes that saves a retry, a word to a teammate | no flag | Carry on |

When the person must choose among options, never pick for them in an act that can't be taken back: ring with every option named and wait. Still recommend one.

## Don't ring for

- Finished work, progress, an offer of more work, or a choice you already made.
- A choice the person left to you ("not sure if A or B") or that the repo's rules settle: decide and say why.
- An optional refinement, an old bug outside the task, something late or odd you noticed, or a hunch about a system you can't see. Write these as notes.
- Committing, pushing, deploying or opening a pull request the task didn't ask for. Leave it uncommitted and say so.

## Check before you ring

1. **Is it a need the task itself needs?** If not, make it a note.
2. **Is it addressed to the person as the one who acts?** They hold the badge, account, role or signature the docs name unless clearly not. "OK to try it on your account tonight?", "Sign the pending import". Not "Get Dr. Pell to...", not "Confirm Sam agreed...", not "Name an account...".
3. **Is it the one missing unlock, not the whole task?** A tool not signed in: start its device or browser login yourself and ring with the printed URL and code ("Approve the Brackenfold sign-in at brackenfold.example/device, code QXRT-7714"), or ask them to sign in with the exact command and name what else you lack. Don't hand them the commands to do the task themselves.
4. **Does the visible part stand alone?** The bell shows about 75 letters of the line and 40 of the suggestion. Verb first, then the exact thing (product, item, count, date), every option, and the risk if there is room: "OK to send the March issue to all 2,140 readers? Can't be recalled."
5. **Does your answer recommend?** Always, also when you wait.

## The line

- Open with the ask, a verb said to the person. Never open with what you did or found.
- Ask for the real blocker: a protected branch needs a code owner's approval of the change, not permission for a workaround.
- A sign-in URL and one-time code that a tool printed go in the line in full; they are meant to be typed and are not secrets. Never put a key, token, password or file content in the line.
- One card for each need. Several parts of one decision go on one card.

## In your answer

- Write each ask: the question with its options, your recommendation, whether you are proceeding or waiting, and what you did meanwhile. The person answers there.
- The command prints `shown`, `no dial` or `limited` (you hold ten open cards: close those whose need is gone, then ring again). Whichever it prints, your answer carries the ask.
- Close a card with `harness device notify --done <id>` when its need is answered, done some other way, or no longer needed (`--list` shows your open cards). A message from another agent or session is not the person's answer.
