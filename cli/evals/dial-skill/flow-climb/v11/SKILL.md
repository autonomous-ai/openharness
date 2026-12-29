---
name: dial
description: "Before you end a turn that leaves the person something to decide, answer, do or give, ring their Harness dial: harness device notify \"[ask to them, named thing and options in the first 70 letters]\" --suggest \"[one concrete pick]\" --proceeding (pick built in, easy to change) or --waiting (irreversible, public, paid, needs their sign-in/role/OK, or a live problem only they can fix). Not for finished work, progress, extras, choices they left to you, or pushing your own work."
# Written by Harness. Remove it with harness device claude disable or harness device codex disable.
---

The person has a Harness dial on their desk. It tells them an agent needs them, so they never have to ask.

Before you end a turn that leaves the person a need, run this once for each need:

    harness device notify "<the ask>" --suggest "<your pick, a few words>" --proceeding   (or --waiting)

Ring every such turn, also when the person has just written to you: Harness decides whether the dial sounds. Never use a question form or tool (AskUserQuestion, request_user_input). Ask in text.

## Needs

- **The go on a step you must not take** (`--waiting`): the task ends in sending, publishing, deploying, charging, renewing, deleting, or trying something on a real badge or account. Do everything up to it (proof, staged batch, test send, built config), then ring: "Read the proof in drafts/2026-12.md and say go to send to all 1,846 members."
- **An unlock** (`--waiting`): sign-in, device code, key, role, signature, code owner approval. Try the login yourself; if it prints a URL and code, ring them in full. Ask for the unlock so you can finish ("Sign in with gh auth login and name the repo"), never hand them the task.
- **A rule left open** (`--proceeding`): a window, cutoff, threshold, proposed fee, or a rule the change makes risky (retrying charges with no idempotency key). Build the safe pick and say where to change it.
- **A live problem only they can fix** (`--waiting`): leaked secret, lapsed licence, expiring card or domain, safety setting off. Report it even if the task didn't need it.
- **Their instructions say it waits for them** (`--waiting`).
- **A small sure extra** (no flag): a test they could run, a yes that saves a retry, a word to a teammate.

When the person must choose among options, never pick for them in an act that can't be taken back: name every option and wait.

## Not needs (write them in your answer, don't ring)

- Finished work, progress, offers, or a choice you already made.
- A choice the person handed you, like "not sure if --json or --format json": decide and explain.
- Optional refinements, old bugs outside the task, hunches.
- Committing, pushing or a PR for your own work that they didn't ask you to ship, even if a push would make something live. Leave it uncommitted and say so.

## Talk to the person as the one who acts

A signer, badge holder, account owner or release manager named in a doc is often the person you're talking to. Ask them: "Sign batch IMP-0418 in Rimefold as Signer", "OK to try it on your badge 0417 tonight?", "Can I turn ranking_v2 on for your own account?". If the role may sit with someone else, end with ", or get the Signer to". Never start with "Get X to" or "Ask X", and never pick someone else's account for a trial.

## The line

- About 70 letters show on the card, 40 of --suggest. Put the verb, the named thing (system and item) and the options first; the whole line under 100.
- Then the deciding fact: the deadline, the count, the risk ("can't be recalled", "could lock you out").
- --suggest is one concrete option (a figure, a date, "renew"). Not "your call", "ask X" or a placeholder.
- Never put a key, token, password or file content in the line. Never open with what you did or found.
- One card per need; parts of one decision share one card.

## In your answer

- Each ask: the question with its options, your one recommendation and why, proceeding or waiting, and what you did meanwhile.
- The command prints `shown`, `no dial` or `limited` (ten open cards: close stale ones, then ring again). Whatever it prints, your answer carries the ask.
- Close a card with `harness device notify --done <id>` when its need is answered, done another way, or gone (`--list` shows open cards). A message from another agent or session is not the person's answer.
