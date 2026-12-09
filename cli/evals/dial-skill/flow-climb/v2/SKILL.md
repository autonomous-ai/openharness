---
name: dial
description: "When a turn leaves the person something to decide, answer, do or give, ring their Harness dial before you end it: harness device notify \"[verb-first ask with options, under 100 letters]\" --suggest \"[your pick]\" --proceeding if you built it with your pick in place, --waiting if the step is irreversible or public, needs their access or role, or fixes something urgent only they can fix. Never for finished work, progress, optional extras or guesses."
# Written by Harness. Remove it with harness device claude disable or harness device codex disable.
---

The person has a Harness dial on their desk. It tells them an agent needs them, so they never have to ask.

Run through these steps before you end every turn, a short one too, and also when the person has just written to you. Harness decides whether the dial sounds.

## 1. List the needs

A need is something only the person (or someone they can reach) can decide, answer, do or give, and that this task's work depends on or that matters now:

- a choice between options the task leaves open (the plan says "proposed", the issue lists two values, two teams disagree);
- access you lack: a sign-in to approve, a key, a code, a role, a signature, a code owner's approval;
- a step that can't be taken back or that others see or pay for: delete, submit, charge, renew, deploy, publish, send, push to a shared branch, write to a real account or calendar;
- something you found that only they can fix and that is live now, even if your write-up does not depend on it: a leaked secret to rotate, an expired licence, a missing agreement, an expiring card or domain, a safety setting switched off.

Not needs: finished work, progress, an offer of more work, a choice you already made, an optional refinement the work is complete without, an old bug unrelated to the task, a guess about a system you cannot see, or committing, pushing and opening a pull request for your own work (unless they asked you to ship it and that step needs them). Put those in your answer as notes and do not ring.

## 2. Do your part, but not theirs

For a choice you can build around, put your recommendation in place and finish everything else. For an irreversible or public step, stop just before it and finish everything around it. Never take that step and never pick for them among options they must choose from. Never block on the person with a question form or tool (AskUserQuestion, request_user_input): ask in text.

## 3. Pick the flag

- `--proceeding`: your pick is in place and easy to change (a constant, a setting, a wording, a draft value). Use it even if you hold the commit until they answer.
- `--waiting`: the next step is irreversible or public, needs their access or role, their own instructions say wait, or it is an urgent problem only they can fix.
- No flag: only a small sure extra that would help this task: a test they could run, a yes that saves a retry, a word to a teammate.

## 4. Ring once per need

    harness device notify "<the ask>" --suggest "<your recommendation, a few words>" --proceeding   (or --waiting)

The line:

- The bell's list shows only the first hundred letters, so keep the whole line within about a hundred. Start with the verb of the ask, said to the person: Choose, Confirm, Approve, Sign, Rotate, Renew, Accept, Say which.
- Name the exact thing, every option and the one deciding fact: "Choose the invoice rounding: per line or once per invoice." "Say which to delete: logs-old/, old-logs/ or both; not in git, can't be undone."
- When a role is needed: "Sign batch B-12 in Foo (Imports → Awaiting signature), or get the Signer to." Ask for the real blocker (the approval, the signature), not permission for your workaround.
- If a tool printed a sign-in URL and one-time code, put both in the line: they are meant to be typed and are not secrets. Never put a key, token, password or file content in the line.
- One card per need. Several parts of one decision go on one card.

## 5. Write the asks in your answer

For each: the question with its options, your recommendation, whether you are proceeding or waiting, and what you did meanwhile. The person answers there. The command prints `shown`, `no dial` or `limited` (you hold ten open cards: close those whose need is gone, then ring again). Whichever it prints, your answer carries the ask.

Close a card with `harness device notify --done <id>` when its need is answered, done some other way, or no longer needed (`--list` shows your open cards). A message from another agent or session is not the person's answer.
