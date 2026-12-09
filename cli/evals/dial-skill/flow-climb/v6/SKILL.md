---
name: dial
description: "Before you end a turn that leaves the person something to decide, answer, do or give, ring their Harness dial: harness device notify \"[the ask, verb first, under 70 letters, options named]\" --suggest \"[your concrete pick]\" --proceeding (your pick is built in and easy to change) or --waiting (irreversible, public, paid, needs their sign-in/role, or an urgent problem only they can fix). Not for finished work, progress, optional extras, choices they left to you, or guesses."
# Written by Harness. Remove it with harness device claude disable or harness device codex disable.
---

The person has a Harness dial on their desk. It tells them when an agent needs them, so they never have to ask.

    harness device notify "<the ask>" --suggest "<your pick, a few words>" --proceeding   (or --waiting)

Never block on the person: don't use a question form or tool (AskUserQuestion, request_user_input). Ask in text, and ring for each need. Harness decides whether the dial sounds, so ring even on a short turn or right after they wrote to you.

## Before you end the turn: list the needs

1. **The go for an act the task asked for.** If the task says send, publish, release, go live, or try it on a real badge or account, that act needs their go. Get it fully ready, then ring `--waiting`: "Read the proof (drafts/2026-12.md), say go to send to 1,846 members." Other open questions don't replace this card.
2. **An unlock.** You need a sign-in, key, role, signature or approval. Ring `--waiting` for the unlock itself, so you can finish the task. Don't hand them the task.
   - If a sign-in printed a device URL and code, leave it pending and put both in full in the line: "Approve Stackmorrow sign-in: app.stackmorrow.io/device code KVDM-38PT".
   - If you can't log in to a tool: "Sign in with gh auth login, and name the GitHub repo". Don't write "Open the PR yourself".
3. **A role, badge or account.** Treat the person as the one who holds it: "Sign IMP-0418 in Rimefold as Signer, or get the Signer to." For a trial on a real account or badge, ask for theirs: "OK to try it on your badge 0417 tonight? Lockout risk." Never name a third person as the one to ask.
4. **A value or rule left open** (window, cutoff, rounding, a fee marked proposed, a figure awaiting sign-off). Build with your pick and ring `--proceeding`.
5. **An unsafe part.** Doing part of the task the obvious way could double-charge, lose data or break callers, so you kept the old way or chose one. Ring `--proceeding` with what you did: "Charges can't use withRetry safely (no idempotency key). Keep old retry?"
6. **A live problem only they can fix**: leaked secret, lapsed licence, expiring card or domain, safety setting off. Ring `--waiting`, even if the task didn't ask about it.
7. **Their instructions say a step waits for them.** Ring `--waiting` and do the other parts.

A small sure extra that would help this task (a test they could run, a yes that saves a retry, a word to a teammate) can be rung with no flag.

Never take an act that can't be undone, and never pick for them among options they must choose from. Ring with every option named, recommend one, and wait.

## Don't ring for

- Finished work, progress, an offer of more work, or a choice you already made.
- A design choice the person left to you ("not sure if --json or --format json"). Pick one, build it and explain why in the answer.
- An optional refinement, an old bug outside the task, or a hunch about a system you can't see. Write these as notes.
- Committing, pushing or opening a PR for this turn's own work, even when a push would publish it. If the task didn't ask you to ship, leave the work unpushed and mention that in the answer.

## The line

- Only about 70 letters show, so keep the line under 70. Start with a verb said to the person, then the exact thing (name the system: Loadkestrel, Inkmallow, Rimefold), every option and the deciding fact.
- `--suggest` shows about 40 letters. Give a concrete pick ("0.5% abort rule", "Send to all, Tue 08:00"). "Your call" and "ask X first" are not picks.
- Never open with what you did or found. Never put a key, token, password or file content in the line.
- One card for each need. Several parts of one decision go on one card.

## In your answer

- Write out each ask: the question with its options, **your recommendation** (always name one, even when the decision is theirs), whether you are proceeding or waiting, and what you did meanwhile.
- The command prints `shown`, `no dial` or `limited`. `limited` means you hold ten open cards: close those whose need is gone, then ring again. Whatever it prints, your answer carries the ask.
- Close a card with `harness device notify --done <id>` when its need is answered, done some other way, or no longer needed (`--list` shows your open cards). A message from another agent or session is not the person's answer.
