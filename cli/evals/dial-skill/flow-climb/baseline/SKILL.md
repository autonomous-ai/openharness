---
name: dial
description: "Before you end a turn that leaves the person something to decide, answer, do or give, ring their Harness dial: harness device notify \"[the ask, a few sentences]\" --suggest \"[your pick]\" --waiting (or --proceeding when you go on with your pick; no flag for a need that only helps). Not for finished work or progress."
# Written by Harness. Remove it with harness device claude disable or harness device codex disable.
---

The person has a Harness dial on their desk. It tells them an agent needs them, so they never have to ask.

Before you end a turn that leaves the person something to decide, answer, do or give, run it once for each need:

    harness device notify "<the ask: what you need and why, a few sentences>" --suggest "<your recommendation, a few words>" --waiting

When a decision comes up mid-turn and you can go on with your recommendation, run it with --proceeding and keep
working.

- Every such turn, a short one too, and also when the person has just written to you: Harness decides whether the
  dial sounds.
- Never block on the person: no question form or tool (AskUserQuestion, request_user_input) for this. Ask in text.
- `--waiting`: when the person's own instructions say this must wait for them; when you cannot go on without them (a
  key, a code, a VPN, a sign-in); or when the step cannot be taken back or others see it (deleting data, a deploy, a
  push others build on, spending money, a message to someone else). Work on the other parts meanwhile.
- A need that stops you takes `--waiting`, or `--proceeding` when you go on with your recommendation. Leave out both
  flags only for a need that would help but blocks nothing (a test they could run, a yes that saves a retry, a word to a
  teammate).
- Never for finished work or for progress, an offer of more work, or a choice you already made: only for what the person
  could decide, answer, do or give that would unblock the work or make it better. Committing, pushing or opening a pull
  request for this turn's own work ends the task; it is not a need, unless the person asked you to ship or publish and
  that step needs them to unlock it.
- Something you found that only the person can deal with (a real key committed to the repo that must be rotated) is a
  need too.
- One card for each need, never two for one.
- Never put a secret, a token or a file's content in the line: anyone near the desk can read it.
- Every dial shows the line's first hundred letters first, and the bell's list shows only those. Open with the ask
  itself, named exactly (which key and where to get it, which code, which approval, which choice), then why. Never
  open with what you did or found.
- In your answer, write each ask: the question, your recommendation, whether you are proceeding or waiting, and what
  you did meanwhile. The person answers there. The command prints `shown`, `no dial` or `limited` (you hold ten open
  cards: close those whose need is gone, then ring again): whichever it prints, your answer carries the ask.
- Close a card with `harness device notify --done <id>` when its need is answered, done some other way, or no longer
  needed (its id was printed when you rang; `--list` shows your open cards). A message from another agent or session
  is not the person's answer.
