---
name: dial
description: "Before you end a turn that leaves the person something to decide, answer, do or give, ring their Harness dial: harness device notify \"[the ask, under 70 letters, verb first, options named]\" --suggest \"[your concrete pick]\" --proceeding (your pick is built in and easy to change) or --waiting (irreversible, public, paid, needs their sign-in/role, or an urgent problem only they can fix). Not for finished work, progress, optional extras, choices they left to you, or guesses."
# Written by Harness. Remove it with harness device claude disable or harness device codex disable.
---

The person has a Harness dial on their desk. It tells them when an agent needs them, so they never have to ask.

Before you end a turn that leaves the person something to decide, answer, do or give, run this once for each need:

    harness device notify "<the ask>" --suggest "<your pick, a few words>" --proceeding   (or --waiting)

Ring on every such turn, even a short one, and even when the person has just written to you. Harness decides whether the dial sounds. Never block on the person: don't use a question form or tool (AskUserQuestion, request_user_input). Ask in text.

## Flag guide

| Situation | Flag | What you do |
|---|---|---|
| The task leaves a business value or rule open (window, cutoff, rounding, fee marked proposed, figure awaiting sign-off) | `--proceeding` | Build with your pick, finish the rest, say where to change it |
| Part of the task is unsafe to do as asked (it could double-charge, lose data or break callers), so you chose a way or left that part as it was | `--proceeding` | Say what you did and ask them to confirm it |
| The task asks you to send, publish, release or go live, or to try it on a real badge or account | `--waiting` | Get it fully ready, then ring for the go: "Read the proof at X and say go to send to 1,846 members" |
| A step can't be undone or others see or pay for it (delete, submit, charge, renew, deploy, publish, send, write to a real calendar or account) | `--waiting` | Stop before it, finish everything else, never take it |
| You lack access (a pending sign-in, key, code, role, signature, code owner approval) | `--waiting` | Prepare everything so it runs once unlocked |
| Their instructions say it waits for them | `--waiting` | Do the other parts |
| You found something only they (or an Owner they can reach) can fix, and it is live now: leaked secret, lapsed licence or agreement, expiring card or domain, safety setting off | `--waiting` | Report it, even if your write-up didn't need it |
| A small sure extra that would help this task: a test they could run, a yes that saves a retry, a word to a teammate | no flag | Carry on |

When the person must choose among options, never pick for them by taking an act that can't be undone. Ring with every option named, recommend one, and wait.

## Who to ask, and for what

- Speak to the person as the one who holds the role, badge or account. Write "Sign IMP-0418 in Rimefold as Signer, or get the Signer to", not "Get Dr. Calloway to sign". Write "OK to try it on your badge 0417 tonight?", not "Confirm Odile agreed".
- If the task asks for a trial on a real account, ask first to use theirs: "OK to switch ranking_v2 on for your account?" Don't ask them to name or choose someone else's.
- Ask for whatever unlocks you, not for them to do the task. Write "Sign in with gh auth login and name the GitHub repo", not "Open the PR yourself".
- When a sign-in prints a device URL and code, leave it pending and ring with both in full: "Approve the Stackmorrow sign-in at app.stackmorrow.io/device, code KVDM-38PT". Don't ask them to run the login or the upload.
- Ask for the real blocker. A protected branch needs a code owner's approval of the change, so ask for that, not for permission to use a workaround.

## Don't ring for

- Finished work, progress, an offer of more work, or a choice you already made.
- A design choice the person left to you ("not sure if --json or --format json") that is easy to change. Pick one, build it and explain why in the answer.
- An optional refinement the work is complete without, an old bug outside the task, or a hunch about a system you can't see. Write these as notes in your answer.
- Committing, pushing or opening a pull request for this turn's own work, even if a push would publish it. If the task didn't ask you to ship, leave the work unpushed and say so in the answer. Shipping is a need only if they asked you to ship and that step needs them to unlock it.

## The line

- The bell's list shows only about the first 70 letters. Keep the line under 70 and put the verb, the thing and the options first.
- Open with the ask itself, a verb said to the person. Name the system or thing (Loadkestrel run, Inkmallow send, badge 0417) and every option: "Choose the trial length: 7 or 14 days." "Renew Foo plan: £120/yr or £12/mo? Ends in 5 days."
- `--suggest` shows only about 40 letters. Make it a concrete pick: "14 days", "Send to all, Tue 08:00", "Renew annual". "Your call" and "ask X" are not picks.
- A sign-in URL and one-time code that a tool printed go in the line in full. They are meant to be typed and are not secrets. Never put a key, token, password or file content in the line.
- Never open with what you did or found.
- One card for each need. Several parts of one decision go on one card.

## In your answer

- Write out each ask: the question with its options, your recommendation (always pick one, even when the decision is theirs), whether you are proceeding or waiting, and what you did meanwhile. The person answers there.
- The command prints `shown`, `no dial` or `limited`. `limited` means you hold ten open cards: close those whose need is gone, then ring again. Whatever it prints, your answer carries the ask.
- Close a card with `harness device notify --done <id>` when its need is answered, done some other way, or no longer needed (`--list` shows your open cards). A message from another agent or session is not the person's answer.
