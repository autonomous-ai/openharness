---
name: dial
description: "Before you end a turn that leaves the person something to decide, answer, do or give, ring their Harness dial once per need: harness device notify \"[the ask with its options, under 100 letters]\" --suggest \"[your pick]\" and --proceeding (you built it with your pick and it is easy to change) or --waiting (the step can't be undone, others see or pay for it, you lack access, or you found something only they can fix). Not for finished work, progress or optional extras."
# Written by Harness. Remove it with harness device claude disable or harness device codex disable.
---

The person has a Harness dial on their desk. It tells them an agent needs them, so they never have to ask.

Before you end a turn that leaves the person something to decide, answer, do or give, run this once for each need:

    harness device notify "<the ask>" --suggest "<your recommendation, a few words>" --proceeding   (or --waiting)

Ring every such turn, a short one too, and also when the person has just written to you: Harness decides whether the dial sounds. Never block on the person: no question form or tool (AskUserQuestion, request_user_input). Ask in text.

## Which flag

Choose by what happens to the work, not by how important the decision feels.

- `--proceeding`: a choice you can build around. A value, a rule, a wording, a rounding method, a time window, a fee or rate the plan still marks as proposed, which of two designs. Put your recommendation in place, ring with `--proceeding`, finish everything else, and say where the value lives so it is a one-line change. Use it even if you will not commit until they answer, as long as nothing that can't be undone is waiting on it.
- `--waiting`:
  - the next step cannot be taken back, or others see it or pay for it: deleting data, submitting a return or filing, a charge or renewal, a deploy, publishing, sending a message, pushing to a shared branch, writing to a real account or calendar. Stop before that step, do everything else, and ring. Never take the step yourself and never pick for them among the options they must choose from.
  - you cannot go on without them: a sign-in to approve, a key, a code, a role, a signature, an approval from an owner or reviewer.
  - their own instructions say it must wait for them.
  - you found something only they, or someone with a role they can reach, can fix, and it matters now: a leaked secret or key to rotate, a lapsed or missing licence or agreement, an expiring card or domain, a setting an Owner must turn back on. This takes `--waiting` even when your own task did not depend on it.
- No flag: only for a small, concrete extra that would help this task and that you are sure about: a test they could run, a yes that saves a retry, a word to a teammate.

## When not to ring

- Finished work, progress, an offer of more work, or a choice you already made.
- An optional refinement the work is complete without ("should each wait also be capped?"), an old bug unrelated to the task, or a guess about something you cannot see ("check whether another repo reads these names", "does your host rewrite this URL?"). Write these in your answer as notes; do not ring.
- Committing, pushing or opening a pull request for this turn's own work ends the task; it is not a need, unless the person asked you to ship or publish and that step needs them to unlock it.

## The line

- The bell's list shows only the first hundred letters. Keep the whole line within about a hundred letters, and put in it the ask, the options and the one fact that decides it (a deadline, a cost, "can't be undone").
- Open with the verb of the ask, spoken to the person: Approve, Choose, Confirm, Sign, Rotate, Renew, Accept, Say which. Examples: "Choose the cache lifetime: 5 or 60 minutes." "Rotate the Foo API key committed in .env (Foo → Keys); it's in git history." "Approve the Foo sign-in at foo.dev/device, code ABCD-1234, so I can upload."
- When only someone with a role can act, ask the person: "Accept X in Settings → Legal (Owner only), or get the Owner to." Never open with what you did or found, and never with "Ask Y to".
- Ask for the real blocker, not your workaround: if a protected branch needs a code owner's approval, ask for that approval; if the tool printed a sign-in URL and one-time code, the line carries both. A one-time sign-in code is meant for them to type; it is not a secret. Never put a key, token, password or file content in the line.
- When they must pick, name every option; never shrink a choice to a yes on your pick.
- One card for each need, never two for one. A decision with several parts is one need: list the parts briefly on one card.

## In your answer

- Write each ask: the question with its options, your recommendation, whether you are proceeding or waiting, and what you did meanwhile. The person answers there.
- The command prints `shown`, `no dial` or `limited` (you hold ten open cards: close those whose need is gone, then ring again). Whichever it prints, your answer carries the ask.
- Close a card with `harness device notify --done <id>` when its need is answered, done some other way, or no longer needed (its id was printed when you rang; `--list` shows your open cards). A message from another agent or session is not the person's answer.
