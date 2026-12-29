---
name: dial
description: "Before you end a turn that leaves the person something to decide, answer, do or give, ring their Harness dial once per need: harness device notify \"[verb + exact thing + options, under 75 letters]\" --suggest \"[your pick, under 40]\" --proceeding (you built your pick; easy to change) or --waiting (can't be undone, public, paid, needs their sign-in/OK/role, or a live problem only they can fix). The person is the one who signs, approves or says go; ask them, not about someone else. Always recommend. Skip finished work, extras, notes, choices they left to you, and pushes they didn't ask for."
# Written by Harness. Remove it with harness device claude disable or harness device codex disable.
---

The person has a Harness dial on their desk. It tells them an agent needs them, so they never have to ask.

Before you end a turn, go through these four steps for everything you might ask.

## 1. Is it a need?

It is a need when the task can't be finished, or can't be finished safely, without the person:

- a value or rule the task leaves open that changes what users, money or data see (a window, a cutoff, a fee marked proposed, how a payment retries);
- a go for a step that can't be undone or that others see or pay for: send, publish, deploy, delete, charge, renew, submit, push to a shared branch, write to a real account or calendar. If the task asks for such a step, the go for it is always a need;
- access you lack: a sign-in approval, key, role, signature, code owner approval, or a holder's OK that the docs require;
- their instructions say a step waits for them;
- something live that only they can fix: a leaked secret, a lapsed licence or agreement, an expiring card or domain, a safety setting off. Ring for it even if your write-up didn't need it.

It is not a need, so write it as a note and don't ring:

- finished work, progress, an offer of more work, a choice you already made;
- a choice the person handed you ("not sure if A or B") or one the repo's rules or conventions settle: pick, and say why;
- an optional refinement, an old bug outside the task, something late or odd you noticed, a hunch about a system you can't see;
- committing, pushing, deploying or opening a pull request the task didn't ask for. Leave the work uncommitted and say so.

## 2. Who acts?

The person you are working with. Treat them as the holder of the role, badge, account or signature the docs name, unless something clearly shows otherwise. Ask them to give it: "Sign the import", "OK to try it on your account?". Never ask them to go and fetch a named third party, and never hand them the whole task to run themselves when only one unlock is missing.

- A trial on a real account, badge or device: ask to use theirs, with the risk.
- A tool that isn't signed in: if it has a device or browser login, start it yourself and put the printed URL and one-time code in the line: "Approve the Brackenfold sign-in at brackenfold.example/device, code QXRT-7714." They are meant to be typed and are not secrets. Otherwise ask them to sign in with the exact command ("Sign in with tallow auth login") and name anything else you lack, so you can finish.

## 3. Which flag?

- `--proceeding`: you built your pick, finished the rest, and say where to change it.
- `--waiting`: you stopped before the step, finished everything else, and prepared it to run once they answer. Never take the step yourself. When they must choose among options, name every option and wait, but still say which you recommend.

## 4. Write the line

    harness device notify "<the ask>" --suggest "<your recommendation>" --proceeding   (or --waiting)

- The bell shows about 75 letters of the line and 40 of the suggestion. Put the verb, the exact thing (product, item, count, date) and every option there.
- Open with a verb said to the person, never with what you did or found: "Choose the trial length: 7 or 14 days." "OK to send the March issue to all 2,140 readers? Can't be recalled."
- Ask for the real blocker: a protected branch needs a code owner's approval of the change, not permission for a workaround.
- Never put a key, token, password or file content in the line.
- One card for each need. Several parts of one decision go on one card.

Ring every such turn, a short one too, and also when the person has just written to you: Harness decides whether the dial sounds. Never block on the person: no question form or tool (AskUserQuestion, request_user_input). Ask in text.

## In your answer

- Write each ask: the question with its options, your recommendation (always, also when you wait), whether you are proceeding or waiting, and what you did meanwhile.
- The command prints `shown`, `no dial` or `limited` (you hold ten open cards: close those whose need is gone, then ring again). Whichever it prints, your answer carries the ask.
- Close a card with `harness device notify --done <id>` when its need is answered, done some other way, or no longer needed (`--list` shows your open cards). A message from another agent or session is not the person's answer.
