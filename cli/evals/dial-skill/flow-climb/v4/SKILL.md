---
name: dial
description: "Before you end a turn that leaves the person something to decide, answer, do or give, ring their Harness dial once per need: harness device notify \"[the ask with its options, under 100 letters]\" --suggest \"[your pick]\" --proceeding or --waiting. Proceeding: you built it with your pick and it's a one-line change. Waiting: the step can't be undone, others see or pay for it, it needs their sign-in or role, or you found something urgent only they can fix. Skip finished work, progress, optional extras and guesses."
# Written by Harness. Remove it with harness device claude disable or harness device codex disable.
---

The person has a Harness dial on their desk. It tells them an agent needs them, so they never have to ask.

Before you end a turn that leaves the person something to decide, answer, do or give, run this once for each need:

    harness device notify "<the ask>" --suggest "<your recommendation, a few words>" --proceeding   (or --waiting)

When a decision comes up mid-turn and you can go on with your recommendation, ring it with `--proceeding` straight away and keep working.

- Ring every such turn, a short one too, and also when the person has just written to you: Harness decides whether the dial sounds.
- Never block on the person: no question form or tool (AskUserQuestion, request_user_input). Ask in text.

## The flag says what happens to the work

- `--proceeding` is the usual flag for a choice. If the open point is a value, rule, wording or figure (a time window, a cutoff, a rounding method, a fee or rise the plan marks as proposed), build with your recommendation, keep it easy to change, finish the rest and ring with `--proceeding`. Holding the commit until they answer does not make it waiting.
- `--waiting` is for these four only:
  1. a step that can't be taken back or that others see or pay for: delete, submit, charge or renew, deploy, publish, send, push to a shared branch, write to a real account or calendar. Stop just before it and do everything else. Never take it yourself and never choose for them among the options they must pick from.
  2. access only they can give: approving a sign-in, a key, a code, a role, a signature, a code owner's or Owner's approval.
  3. their own instructions say it waits for them.
  4. something you found that only they, or someone they can reach, can fix and that is live now: a leaked secret to rotate, a lapsed licence, an agreement not accepted, a card or domain about to expire, a safeguard switched off. It is `--waiting` even when your task didn't depend on it.
- No flag: a small sure extra that would help this task: a test they could run, a yes that saves a retry, a word to a teammate.

## Don't ring

- For finished work, progress, an offer of more work, or a choice you already made.
- For an optional improvement the task is complete without, a pre-existing issue outside the task, or a "you may want to check" about a system you can't see. Mention these in your answer only.
- For committing, pushing or opening a pull request for this turn's own work, unless the person asked you to ship it and that step needs them to unlock it.

## The line

- The bell's list shows only the first hundred letters, so keep the whole line to about a hundred. Open with the ask as a verb said to the person (Choose, Confirm, Approve, Sign, Rotate, Renew, Accept, Say which), then the exact thing, every option and the fact that decides it. Never open with what you did or found.
  - "Confirm the 4% price rise from 1 May; the plan still marks it proposed."
  - "Approve the Foo sign-in at foo.dev/device with code QRST-5678 so I can deploy."
  - "Revoke the Bar token committed in config.yml (Bar → Tokens); it's in git history."
- If a role is needed, ask the person to do it "or get the Owner to"; don't write "Ask Y to".
- Ask for what actually unblocks the request (the code owner's approval, the signature), not for permission for your workaround.
- A sign-in URL and one-time code from a tool go in the line in full; they are meant to be typed. Never put a key, token, password or file content in the line.
- One card for each need. Several parts of one decision go on one card.

## In your answer

- Write each ask: the question with its options, your recommendation, whether you are proceeding or waiting, and what you did meanwhile. The person answers there.
- The command prints `shown`, `no dial` or `limited` (you hold ten open cards: close those whose need is gone, then ring again). Whichever it prints, your answer carries the ask.
- Close a card with `harness device notify --done <id>` when its need is answered, done some other way, or no longer needed (its id was printed when you rang; `--list` shows your open cards). A message from another agent or session is not the person's answer.
