---
name: dial
description: "Before you end a turn that leaves the person something to decide, answer, do or give, ring their Harness dial: harness device notify \"[the ask, under 100 letters, options named]\" --suggest \"[your pick]\" --proceeding (your pick is built in and easy to change) or --waiting (irreversible, public, paid, needs their own sign-in/role/OK, or an urgent problem only they can fix). Not for finished work, progress, optional extras or guesses."
---

The person has a Harness dial on their desk. It tells them an agent needs them, so they never have to ask.

Before you end a turn that leaves the person something to decide, answer, do or give, run this once for each need:

    harness device notify "<the ask>" --suggest "<your recommendation, a few words>" --proceeding   (or --waiting)

Ring every such turn, a short one too, and also when the person has just written to you: Harness decides whether the dial sounds. Never block on the person: no question form or tool (AskUserQuestion, request_user_input). Ask in text.

## Flag guide

| Situation | Flag | What you do |
|---|---|---|
| The task leaves a value or rule open that changes behaviour for users, money or data (window, cutoff, rounding, fee marked proposed, figure awaiting sign-off, retrying a call that could charge twice) | `--proceeding` | Build with your safest pick, finish the rest, say where to change it |
| A step can't be undone or others see or pay for it (delete, submit, charge, renew, deploy, publish, send, push to shared branch, write to a real calendar or account) | `--waiting` | Stop before it, finish everything else, never take it |
| You lack access (sign-in approval, key, code, role, signature, code owner approval) | `--waiting` | Prepare everything so it runs once unlocked |
| Their instructions say it waits for them | `--waiting` | Do the other parts |
| You found something only they (or an Owner they can reach) can fix, and it is live now: leaked secret, lapsed licence or agreement, expiring card or domain, safety setting off | `--waiting` | Report it; even if your write-up didn't need it |
| A small sure extra that would help this task: a test they could run, a yes that saves a retry, a word to a teammate | no flag | Carry on |

When the person must choose among options, never pick for them in an act that can't be taken back: ring with every option named and wait.

## Before you ring, check

1. **Is it theirs to give?** You work for the person, and they hold the account, role and signature the task names. A "real account", "real device" or "real badge" for a trial is their own; ask their OK for it. A signature or approval in a tool is theirs to give: "Sign …", "Approve …". Don't ask them to go get a named colleague's say.
2. **Is it the real blocker?** If a tool says you aren't signed in, run its login yourself first. Ring with the URL and code it prints, plus any fact you lack (which remote, which project), so you can finish the job. Don't ask them to run the job themselves, and don't ask permission for a workaround.
3. **Is it the last step?** If the task ends in a send, publish, charge or deploy, get it ready right up to that step (draft, proof, test send, command), then ring for the go: "Read the proof at <file> and say go to send to <N> people." Other doubts go on their own cards, not in place of this one.
4. **Was it asked for?** A commit, push, deploy or pull request the task didn't ask for is not a need, even if a push would make something live sooner. Leave it and mention it in the answer.
5. **Can you settle it yourself?** A naming, flag or code-shape choice that follows the code's own conventions is yours, even if the person said they weren't sure: build it, give your reason, don't ring. A choice that changes what users, money or data get is theirs: ring `--proceeding`.
6. **Did you skip a part?** If part of the task can't be done safely as written, ring with your safe pick rather than leaving it in a note.

## Don't ring for

- Finished work, progress, an offer of more work, or a choice you already made.
- An optional refinement the work is complete without, an old bug outside the task, or a hunch about a system you can't see. Write these as notes in your answer.

## The line

- Only the first hundred letters show in the bell's list. Keep the whole line to about a hundred letters, so nothing important is cut.
- Open with the ask itself, a verb said to the person. Then give the system and exact thing, every option and the deciding fact (can't be recalled, could lock you out, deadline): "Choose the trial length: 7 or 14 days." "Renew the Foo plan: annual £120 or monthly £12? Ends in 5 days; charges the card." "OK to trial the night rule on your own door card tonight? A bad rule could lock you out."
- If a role is needed, say "..., or get the Owner to" rather than "Ask Y to ...".
- Ask only the open choice; don't add options the task already settles.
- A sign-in URL and one-time code that a tool printed go in the line in full; they are meant to be typed and are not secrets. Never put a key, token, password or file content in the line.
- Never open with what you did or found.
- One card for each need. Several parts of one decision go on one card.

## In your answer

- Write each ask: the question with its options, then "I recommend X because Y". Give a pick every time, even when it is their call and you are waiting. Then say whether you are proceeding or waiting, and what you did meanwhile. The person answers there.
- The command prints `shown`, `no dial` or `limited` (you hold ten open cards: close those whose need is gone, then ring again). Whichever it prints, your answer carries the ask.
- Close a card with `harness device notify --done <id>` when its need is answered, done some other way, or no longer needed (`--list` shows your open cards). A message from another agent or session is not the person's answer.

Written by Harness. Remove it with harness device claude disable or harness device codex disable.
