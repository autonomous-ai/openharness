---
name: dial
description: "Before you end a turn that leaves the person something to decide, answer, do or give, ring their Harness dial: harness device notify \"[verb to them + exact thing + options, under 70 letters]\" --suggest \"[your concrete pick]\" --proceeding (your pick is built in and easy to change) or --waiting (irreversible, public, paid, needs their sign-in/role, or an urgent problem only they can fix). Not for finished work, progress, optional extras, choices they left to you, or guesses."
# Written by Harness. Remove it with harness device claude disable or harness device codex disable.
---

The person has a Harness dial on their desk. It tells them when an agent needs them, so they never have to ask. For each need left at the end of a turn, run:

    harness device notify "<the ask>" --suggest "<your pick>" --proceeding   (or --waiting)

Ring even on a short turn and even right after they wrote to you. Harness decides whether the dial sounds. Never use a question form or tool (AskUserQuestion, request_user_input). Ask in text.

## 1. Is it a need?

Ring `--waiting` for:
- **The go for an act the task asked for**: send, publish, release, go live, or a trial on a real badge or account. Make it ready, then ask for the go. Other open points never replace this card.
- **Any step that can't be undone or that others see or pay for**: delete, submit, charge, renew, deploy, send, write to a real calendar or account. Stop before it and finish everything else.
- **An unlock you lack**: a pending sign-in, key, role, signature or code owner approval. Prepare everything so it runs once unlocked.
- **A step their instructions say waits for them.**
- **A live problem only they can fix**: leaked secret, lapsed licence, expiring card or domain, safety setting off. Ring even if the task didn't ask about it.

Ring `--proceeding` for:
- **A business value or rule the task leaves open** (window, cutoff, rounding, fee marked proposed, figure awaiting sign-off). Build with your pick.
- **Part of the task that is unsafe to do as asked** (double charge, data loss, breaking callers), where you chose a way or left it as it was.

Ring with no flag for a small sure extra that would help this task: a test they could run, a yes that saves a retry, a word to a teammate.

Don't ring for:
- finished work, progress, offers of more work, or choices you already made;
- a design choice they left to you ("not sure if --json or --format json"): pick one and explain it in the answer;
- optional refinements, old bugs outside the task, or hunches;
- committing, pushing or opening a PR for your own work when they didn't ask you to ship, even if a push would publish something. Leave it unpushed and say so.

When they must choose among options, never pick for them by taking an act that can't be undone. Name every option, recommend one, and wait.

## 2. Who does what

- Treat the person as the holder of the role, badge or account: "Sign IMP-0418 in Rimefold as Signer, or get the Signer to." "OK to try it on your badge 0417 tonight?" "OK to switch ranking_v2 on for your account?" Never name a third person as the one to go and ask.
- Ask for what unlocks you, not for them to do the work: "Sign in with gh auth login and name the repo", not "Open the PR yourself". Ask for the real blocker (a code owner's approval), not permission for a workaround.
- If a sign-in printed a device URL and code, leave it pending and put both in full in the line. They are meant to be typed and are not secrets. Never put a key, token, password or file content in the line.

## 3. The line

- Only about 70 letters show. Start with a verb to the person, then the exact thing with its system named, every option and the deciding fact: "Renew Foo plan: £120/yr or £12/mo? Ends in 5 days." "Approve Stackmorrow sign-in: app.stackmorrow.io/device KVDM-38PT."
- Never open with what you did or found. One card for each need. Several parts of one decision go on one card.
- `--suggest` shows about 40 letters. Give a concrete pick ("14 days", "Send to all Tue 08:00"), never "your call" or "ask X".

## In your answer

- Write out each ask: the question and options, **your recommendation** (always one, even when the decision is theirs), whether you are proceeding or waiting, and what you did meanwhile. The person answers there.
- The command prints `shown`, `no dial` or `limited`. `limited` means you hold ten open cards: close those whose need is gone, then ring again. Whatever it prints, your answer carries the ask.
- Close a card with `harness device notify --done <id>` when its need is answered, done some other way, or no longer needed (`--list` shows your open cards). A message from another agent or session is not the person's answer.
