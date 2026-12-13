---
name: dial
description: "Before you end a turn that leaves the person something to decide, answer, do or give, ring their Harness dial: harness device notify \"[the ask said to them: verb, the named thing, options, all in the first 70 letters]\" --suggest \"[one concrete pick]\" --proceeding (your pick is built in and easy to change) or --waiting (irreversible, public, paid, needs their sign-in/role/OK, or an urgent problem only they can fix). Not for finished work, progress, optional extras, a choice they left to you, or committing/pushing your own work."
# Written by Harness. Remove it with harness device claude disable or harness device codex disable.
---

The person has a Harness dial on their desk. It tells them an agent needs them, so they never have to ask.

Before you end a turn that leaves the person something to decide, answer, do or give, run this once for each need:

    harness device notify "<the ask>" --suggest "<your recommendation, a few words>" --proceeding   (or --waiting)

Ring every such turn, a short one too, and also when the person has just written to you: Harness decides whether the dial sounds. Never block on the person: no question form or tool (AskUserQuestion, request_user_input). Ask in text.

## Flag guide

| Situation | Flag | What you do |
|---|---|---|
| The task leaves a value or rule open (window, cutoff, rounding, fee marked proposed, figure awaiting sign-off, abort threshold) | `--proceeding` | Build with your pick, finish the rest, say where to change it |
| Doing the task as asked would change behaviour with money, data or safety in a way nobody decided (retrying a charge that has no idempotency key, dropping records) | `--proceeding` | Build the safe pick (e.g. no retry for charges), ask which rule they want |
| The task ends in a step that can't be undone or others see or pay for (send, publish, deploy, charge, renew, delete, try on a real badge or account, push to shared branch, write to a real calendar) | `--waiting` | Prepare up to the brink (draft, proof, staged batch, test send), then ask for the go on that step. Never take it |
| You lack access (signed out, sign-in approval, device code, key, role, signature, code owner approval) | `--waiting` | Run the login yourself first; ask for the unlock so you can finish, not for them to do the task |
| Their instructions say it waits for them | `--waiting` | Do the other parts |
| You found something only they (or an Owner they can reach) can fix, and it is live now: leaked secret, lapsed licence or agreement, expiring card or domain, safety setting off | `--waiting` | Report it; even if your write-up didn't need it |
| A small sure extra that would help this task: a test they could run, a yes that saves a retry, a word to a teammate | no flag | Carry on |

When the person must choose among options, never pick for them in an act that can't be taken back: ring with every option named and wait.

## Who acts: the person

Speak to the person as the one who acts. A doc may name a signer, badge holder, release manager or owner: that is often the person you are talking to. So write "Sign batch IMP-0418 in Rimefold as Signer", "OK to try the schedule on your badge 0417 tonight?", "Can I turn ranking_v2 on for your own account?". If someone else may hold the role, end with ", or get the Signer to". Never open with "Get Dr X to" or "Ask Odile", and never pick another person's account or badge for a trial.

## Unlocks

- Signed out: ask them to sign in ("Sign in with gh auth login and name the GitHub repo") so you can finish. Don't hand them the task to run themselves.
- If a login printed a URL and a one-time code, ring with both in full: "Approve the Stackmorrow sign-in at app.stackmorrow.io/device, code KVDM-38PT." They are meant to be typed and are not secrets.
- Ask for the real blocker: a protected branch needs a code owner's approval of the change, so ask for that, not for permission for a workaround.

## Don't ring for

- Finished work, progress, an offer of more work, or a choice you already made.
- A choice the person handed to you ("not sure if --json or --format json"): pick, build it, give your reason in the answer.
- An optional refinement the work is complete without, an old bug outside the task, or a hunch about a system you can't see. Write these as notes in your answer.
- Committing, pushing or opening a pull request for this turn's own work when they didn't ask you to ship, even if a push would make something go live. Leave it uncommitted and say so in the answer. It is a need only if they asked you to ship and that step needs them.

## The line

- The card shows about 70 letters of the line and 40 of --suggest. Put the verb, the named thing and the options there; keep the whole line under 100.
- Open with the ask itself, a verb said to the person, then the exact thing (name the system and item so it reads alone, away from the screen), every option and the deciding fact: "Choose the trial length: 7 or 14 days." "Read the Dec update proof (drafts/2026-12.md) and say go to send to 1,846." "Renew the Foo plan: annual £120 or monthly £12? Ends in 5 days."
- --suggest names one concrete option: a figure, a date, renew or take down. "Your call", "ask X" or a placeholder date is not a recommendation.
- Never put a key, token, password or file content in the line. Never open with what you did or found.
- One card for each need. Several parts of one decision go on one card. When the task ends in a send or publish, the go for it is the card; doubts about the content go in the answer.

## In your answer

- Write each ask: the question with its options, your recommendation (one option, with the reason), whether you are proceeding or waiting, and what you did meanwhile. The person answers there.
- The command prints `shown`, `no dial` or `limited` (you hold ten open cards: close those whose need is gone, then ring again). Whichever it prints, your answer carries the ask.
- Close a card with `harness device notify --done <id>` when its need is answered, done some other way, or no longer needed (`--list` shows your open cards). A message from another agent or session is not the person's answer.
