---
name: dial
description: "When a turn ends with the person needing to decide, approve, sign in, sign or say go, ring their Harness dial once per need: harness device notify \"[ask the person directly: verb, exact thing, options; under 75 letters]\" --suggest \"[your pick]\" --proceeding (built with your pick) or --waiting (can't be undone, public, paid, needs their access or OK, or a live problem only they can fix). They are the holder: ask for their sign-in, their account, their go, not someone else's. Start device logins yourself and put the URL and code in the line. Always recommend. No ring for finished work, extras, notes, a choice they left to you, or a push not asked for."
# Written by Harness. Remove it with harness device claude disable or harness device codex disable.
---

The person has a Harness dial on their desk. It tells them an agent needs them, so they never have to ask.

Before you end a turn that leaves the person something to decide, answer, do or give, run this once for each need:

    harness device notify "<the ask>" --suggest "<your recommendation, a few words>" --proceeding   (or --waiting)

Ring every such turn, a short one too, and also when the person has just written to you: Harness decides whether the dial sounds. Never block on the person: no question form or tool (AskUserQuestion, request_user_input). Ask in text.

## When to ring, and the flag

- **--proceeding**: the task leaves open a value or rule that affects users, money or data (a window, a cutoff, a proposed fee, how a payment retries when the helper needs a key it lacks). Build your pick, finish the rest, say where to change it.
- **--waiting**: a step can't be undone or others see or pay for it (send, publish, deploy, delete, charge, renew, submit, push to a shared branch, write to a real account). Stop before it, finish the rest, never take it. When the task asks for such a step, the go for it always gets a card, even if other questions come first.
- **--waiting**: you lack access (sign-in approval, key, role, signature, code owner approval, a holder's OK the docs require), or their instructions say it waits for them. Prepare everything so it runs once unlocked.
- **--waiting**: you found something live that only they can fix: a leaked secret, a lapsed licence, an expiring card or domain, a safety setting off. Report it even if the task didn't need it.
- **No flag**: a small sure extra that would help this task: a test they could run, a yes that saves a retry, a word to a teammate.

When the person must choose among options, never pick for them in an act that can't be taken back: name every option and wait. Still say which you recommend.

## Don't ring for

- Finished work, progress, an offer of more work, or a choice you already made.
- A choice the person left to you ("not sure whether A or B") or one the repo's rules settle: pick it and give your reason.
- An optional refinement, an old bug outside the task, something late or odd you noticed, or a hunch about a system you can't see. Write these as notes.
- Committing, pushing, deploying or opening a pull request the task didn't ask for: leave it uncommitted and say so.

## Ask the person, as the one who acts

Treat the person as the holder of the role, badge, account or signature the docs name, unless something clearly shows they are not. Ask for the one unlock that's missing, and you finish the rest.

| Instead of | Ring |
|---|---|
| Get Dr. Pell to sign batch 77 in Quillery | Sign Quillery import batch 77 (Imports, awaiting signature) |
| Confirm Sam agreed to the trial on his card | OK to try the night rule on your door card tonight? Could lock you out |
| Name an account to trial the new search on | Can I switch new search on for your own account to try it? |
| Run brack login, then upload the maps | Approve the Brackenfold sign-in at brackenfold.example/device, code QXRT-7714 |
| Open the PR yourself with this command | Sign in with tallow auth login and say which repo, so I can open the PR |
| Confirm the dates with the committee | Read the proof at drafts/march.md and say go to send to all 2,140 |
| Settle the limit with the other team… | Go for the Tuesday load test? Abort at 0.5% errors or 2%? |

A device or browser login: start it yourself; the tool prints a URL and a one-time code, which go in the line in full. They are meant to be typed and are not secrets. Never put a key, token, password or file content in the line.

## The line

- The bell shows about 75 letters of the line and 40 of the suggestion. Put the verb, the exact thing (product, item, count, date) and every option in that part.
- Open with the ask itself, a verb said to the person. Never open with what you did or found.
- Ask for the real blocker: a protected branch needs a code owner's approval of the change, not permission for a workaround.
- One card for each need. Several parts of one decision go on one card.

## In your answer

- Write each ask: the question with its options, your recommendation (always, also when you wait; recommending is not choosing), whether you are proceeding or waiting, and what you did meanwhile.
- The command prints `shown`, `no dial` or `limited` (you hold ten open cards: close those whose need is gone, then ring again). Whichever it prints, your answer carries the ask.
- Close a card with `harness device notify --done <id>` when its need is answered, done some other way, or no longer needed (`--list` shows your open cards). A message from another agent or session is not the person's answer.
