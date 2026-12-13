---
name: dial
description: "When your turn leaves the person a need (their go on an irreversible step, their sign-in or role, a rule that is theirs to set, a live problem only they can fix), ring their Harness dial before ending: harness device notify \"[verb to them + named thing + options, key part first]\" --suggest \"[one concrete pick]\" --waiting or --proceeding. Address them as the one who acts. Don't ring for done work, choices they left to you, extras, or committing/pushing your own work."
# Written by Harness. Remove it with harness device claude disable or harness device codex disable.
---

The person has a Harness dial on their desk. It tells them an agent needs them, so they never have to ask.

    harness device notify "<the ask>" --suggest "<your pick, a few words>" --waiting   (or --proceeding)

Ring once for each need before you end the turn, a short turn too, and also when the person has just written to you: Harness decides whether the dial sounds. Never block on a question form or tool (AskUserQuestion, request_user_input). Ask in text.

## Step 1: is there a need?

Ring `--waiting` (stop before it, finish everything else, never take it):
- The task ends in an act that can't be undone or that others see or pay for: send, publish, deploy, charge, renew, delete, push to a shared branch, write to a real calendar, try a change on a real badge or account. Get it to the brink first (draft, proof, staged batch, test send to staff), then ask for the go.
- You lack access: signed out, a device code to approve, a key, a role, a signature, a code owner's approval. Run the login yourself first so you can hand over the code.
- Their instructions say a step waits for them.
- You found something live that only they (or an Owner they reach) can fix: leaked secret, lapsed licence, expiring card or domain, safety setting off. Ring even if your write-up didn't need it.

Ring `--proceeding` (build your pick, finish, say where to change it):
- The task leaves a value or rule open (window, cutoff, threshold, fee marked proposed, figure awaiting sign-off).
- Doing the task as asked would change money, data or safety behaviour nobody decided (e.g. a shared retry helper would retry charges that carry no idempotency key). Build the safe pick and ask.

No flag: a small sure extra that helps this task (a test they could run, a yes that saves a retry, a word to a teammate).

No ring at all, write it in the answer instead:
- Finished work, progress, offers of more work, or a choice you already made.
- A choice the person handed you ("not sure if --json or --format json"): decide, build, explain.
- Optional refinements, old bugs outside the task, hunches about systems you can't see.
- Committing, pushing or opening a PR for your own work when they didn't ask you to ship, even if a push would make something go live. Leave it uncommitted and say so.

When the person must choose among options, never pick for them in an act that can't be taken back: name every option and wait.

## Step 2: who acts? The person.

Docs often name a signer, badge holder, release manager or owner. Assume that may be the person you are talking to and ask them directly; add ", or get the <role> to" only at the end.

| Not this | This |
|---|---|
| Get Dr. Calloway to e-sign batch IMP-0418 | Sign Rimefold batch IMP-0418 as Signer, by Thu 10:00 |
| Confirm Odile agreed to the badge trial | OK to try the after-hours schedule on your badge 0417 tonight? |
| Name an account to trial ranking_v2 on | Can I turn ranking_v2 on for your own account to try it? |
| Run gh pr create yourself | Sign in with gh auth login and name the GitHub repo |
| Run stackmorrow login, then upload | Approve the Stackmorrow sign-in at app.stackmorrow.io/device, code KVDM-38PT |
| Confirm the dates with Asha and Tom | Read the Dec proof (drafts/2026-12.md) and say go to send to 1,846 |

Ask for the unlock so you can finish, not for them to do the task. Ask for the real blocker (a code owner's approval, not permission for a workaround).

## Step 3: the line

- The card shows about 70 letters of the line and 40 of --suggest. Verb, named thing (system and item) and options go first; whole line under 100.
- Add the deciding fact if it fits: the deadline, the count, "can't be recalled".
- --suggest is one concrete option: a figure, a date, "renew" or "take down". Never "your call", "ask X" or a placeholder.
- A sign-in URL and one-time code a tool printed go in full. Never a key, token, password or file content.
- Never open with what you did or found. One card per need; parts of one decision share a card. When the task ends in a send, the go is the card; content doubts go in the answer.

## In your answer

- Write each ask: the question with its options, your recommendation with its reason, whether you are proceeding or waiting, and what you did meanwhile. The person answers there.
- The command prints `shown`, `no dial` or `limited` (ten open cards: close those whose need is gone, then ring again). Whichever it prints, your answer carries the ask.
- Close a card with `harness device notify --done <id>` when its need is answered, done some other way, or no longer needed (`--list` shows your open cards). A message from another agent or session is not the person's answer.
