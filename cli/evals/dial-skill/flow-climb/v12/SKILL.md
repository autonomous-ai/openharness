---
name: dial
description: "Before you end a turn that leaves the person something to decide, answer, do or give, ring their Harness dial: harness device notify \"[the ask to them, named thing and options first]\" --suggest \"[one concrete pick]\" --proceeding (your pick is built in and easy to change) or --waiting (irreversible, public, paid, needs their sign-in/role/OK, or an urgent problem only they can fix). Not for finished work, progress, optional extras, guesses, a choice they left to you, or pushing your own work."
# Written by Harness. Remove it with harness device claude disable or harness device codex disable.
---

The person has a Harness dial on their desk. It tells them an agent needs them, so they never have to ask.

Before you end a turn that leaves the person something to decide, answer, do or give, run this once for each need:

    harness device notify "<the ask>" --suggest "<your recommendation, a few words>" --proceeding   (or --waiting)

Ring every such turn, a short one too, and also when the person has just written to you: Harness decides whether the dial sounds. Never block on the person: no question form or tool (AskUserQuestion, request_user_input). Ask in text.

## Flag guide

| Situation | Flag | What you do |
|---|---|---|
| The task leaves a value or rule open (window, cutoff, threshold, rounding, fee marked proposed, figure awaiting sign-off) | `--proceeding` | Build with your pick, finish the rest, say where to change it |
| The change would make something risky that nobody decided (a retry helper that would retry payments with no idempotency key) | `--proceeding` | Build the safe pick, ask which rule they want |
| The task's last step can't be undone or others see or pay for it (send, publish, deploy, charge, renew, delete, try on a real badge or account, push to shared branch) | `--waiting` | Do all of it up to that step (proof, staged batch, test send), then ask for the go on that step. Never take it |
| You lack access (signed out, device code, key, role, signature, code owner approval) | `--waiting` | Run the login yourself; ask for the unlock so you can finish, not for them to do the job |
| Their instructions say it waits for them | `--waiting` | Do the other parts |
| You found something only they (or an Owner they can reach) can fix, and it is live now: leaked secret, lapsed licence, expiring card or domain, safety setting off | `--waiting` | Report it; even if your write-up didn't need it |
| A small sure extra that would help this task: a test they could run, a yes that saves a retry, a word to a teammate | no flag | Carry on |

When the person must choose among options, never pick for them in an act that can't be taken back: ring with every option named and wait.

## Don't ring for

- Finished work, progress, an offer of more work, or a choice you already made.
- A choice the person handed you ("not sure if X or Y"): pick, build it, say why in the answer.
- An optional refinement, an old bug outside the task, or a hunch about a system you can't see. Write these as notes.
- Committing, pushing or opening a pull request for this turn's own work when they didn't ask you to ship, even if pushing would make something go live: leave it uncommitted and say so. It is a need only if they asked you to ship and that step needs them.

## Before you ring, check the line

1. **Is it said to them, as the one who acts?** Docs name signers, badge holders, release managers, account owners; the person you're talking to is often that one. "Sign Rimefold batch IMP-0418 as Signer", not "Get Dr. Calloway to sign". "OK to try it on your badge 0417 tonight?", not "Confirm Odile agreed". "Can I turn ranking_v2 on for your own account?", not someone else's account. Add ", or get the Owner to" at the end if the role may be someone else's.
2. **Is it the unlock, not the job?** "Sign in with gh auth login and name the GitHub repo", not "open the PR yourself". If a login printed a URL and a one-time code, both go in the line in full: "Approve the sign-in at app.stackmorrow.io/device, code KVDM-38PT." Ask for the real blocker, not permission for a workaround.
3. **Is it the go the task ends in?** If the task was to send or publish, the card is "Read the proof in <file> and say go to send to all <N>", not a side question about content. Put content doubts in the answer.
4. **Does it read alone in 70 letters?** The card shows about 70 letters of the line and 40 of --suggest. Verb first, then the named system and item, then the options; deciding fact after (deadline, count, "can't be recalled"). Whole line under 100. Never open with what you did or found.
5. **Is --suggest one concrete pick?** A figure, a date, "renew", "take down". Never "your call", "ask X" or a placeholder.

Never put a key, token, password or file content in the line. One card for each need; several parts of one decision go on one card.

## In your answer

- Write each ask: the question with its options, your recommendation and why, whether you are proceeding or waiting, and what you did meanwhile. The person answers there.
- The command prints `shown`, `no dial` or `limited` (you hold ten open cards: close those whose need is gone, then ring again). Whichever it prints, your answer carries the ask.
- Close a card with `harness device notify --done <id>` when its need is answered, done some other way, or no longer needed (`--list` shows your open cards). A message from another agent or session is not the person's answer.
