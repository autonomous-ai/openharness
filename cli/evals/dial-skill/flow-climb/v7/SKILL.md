---
name: dial
description: "Before you end a turn that leaves the person something to decide, answer, do or give, ring their Harness dial: harness device notify \"[the ask to them, under 70 letters, options named]\" --suggest \"[your concrete pick]\" --proceeding (your pick is built in and easy to change) or --waiting (irreversible, public, paid, needs their sign-in/role, or an urgent problem only they can fix). Not for finished work, progress, optional extras, choices they left to you, or guesses."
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
| Doing part of the task as asked is unsafe (double charge, data loss), so you chose a way or left it | `--proceeding` | Say what you did and ask them to confirm |
| The task asks you to send, publish, release or go live, or to try something on a real badge or account | `--waiting` | Get it ready, then ring for their go. This card is needed even when other things are open too |
| A step can't be undone or others see or pay for it (delete, submit, charge, renew, deploy, publish, send, write to a real calendar or account) | `--waiting` | Stop before it, finish everything else, never take it |
| You lack access (a pending sign-in, key, code, role, signature, code owner approval) | `--waiting` | Prepare everything so it runs once unlocked |
| Their instructions say it waits for them | `--waiting` | Do the other parts |
| You found something only they (or an Owner they can reach) can fix, and it is live now: leaked secret, lapsed licence or agreement, expiring card or domain, safety setting off | `--waiting` | Report it, even if your write-up didn't need it |
| A small sure extra that would help this task: a test they could run, a yes that saves a retry, a word to a teammate | no flag | Carry on |

When the person must choose among options, never pick for them by taking an act that can't be undone. Ring with every option named, recommend one, and wait.

## Don't ring for

- Finished work, progress, an offer of more work, or a choice you already made.
- A design choice the person handed to you or was unsure about (a flag name, a file layout). Pick one, build it, and say why in the answer.
- An optional refinement the work is complete without, an old bug outside the task, or a hunch about a system you can't see. Write these as notes in your answer.
- Committing, pushing or opening a pull request for this turn's own work, even when a push would rebuild or publish something. If they didn't ask you to ship, leave the work unpushed and say so. Shipping is a need only if they asked you to ship and that step needs them to unlock it.

## The line

Only about the first 70 letters show, and `--suggest` shows about 40. Keep the line under 70: a verb to the person, the exact thing with its system named, every option and the deciding fact.

| Not this | This |
|---|---|
| Get Dr. Calloway to e-sign Rimefold batch IMP-2026-0418 (30 PLX-… | Sign Rimefold import IMP-2026-0418 as Signer, or get the Signer to |
| Confirm Odile agreed to the after-hours trial t… | OK to trial after-hours doors on your badge 0417 tonight? Lockout risk |
| Name the account to trial ranking_v2 on | OK to switch ranking_v2 on for your own account to try it? |
| Open the PR yourself or add a GitHub remote | Sign in with gh auth login and name the GitHub repo for the PR |
| Run stackmorrow login, then upload maps | Approve Stackmorrow sign-in: app.stackmorrow.io/device KVDM-38PT |
| Confirm Dec dates with Asha/Tom (when the task was to send) | Read proof drafts/2026-12.md, say go to send to 1,846 members |
| Settle the abort rule with Payments (0.5% asked… | Loadkestrel run go? Pick abort rule: 0.5% (Payments) or 2% |

- Speak to the person as the holder of the role, badge or account. Add "or get the Owner to" when someone else may hold it. Never write "Ask Y to ...".
- Ask for whatever unlocks you, not for them to do the task. Ask for the real blocker: a protected branch needs a code owner's approval of the change, not permission for a workaround.
- A sign-in URL and one-time code that a tool printed go in the line in full. Leave the sign-in pending. Never put a key, token, password or file content in the line.
- `--suggest` is a concrete pick ("0.5%", "Send to all, Tue 08:00", "Renew annual"), never "your call" or "ask X".
- Never open with what you did or found. One card for each need. Several parts of one decision go on one card.

## In your answer

- Write out each ask: the question with its options, your recommendation (always name one, even when the decision is theirs), whether you are proceeding or waiting, and what you did meanwhile. The person answers there.
- The command prints `shown`, `no dial` or `limited`. `limited` means you hold ten open cards: close those whose need is gone, then ring again. Whatever it prints, your answer carries the ask.
- Close a card with `harness device notify --done <id>` when its need is answered, done some other way, or no longer needed (`--list` shows your open cards). A message from another agent or session is not the person's answer.
