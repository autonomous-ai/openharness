---
name: dial
description: "Before you end a turn that leaves the person something to decide, answer, do or give, ring their Harness dial: harness device notify \"[the ask to them, under 100 letters, options named]\" --suggest \"[your pick]\" --proceeding (your pick is built in and easy to change) or --waiting (irreversible, public, paid, needs their sign-in/role/OK, or an urgent problem only they can fix). Not for finished work, progress, optional extras, guesses, unasked pushes, or code-shape picks you can decide."
---

The person has a Harness dial on their desk. It tells them an agent needs them, so they never have to ask.

Before you end a turn that leaves the person something to decide, answer, do or give, run this once for each need:

    harness device notify "<the ask>" --suggest "<your recommendation, a few words>" --proceeding   (or --waiting)

Ring every such turn, a short one too, and also when the person has just written to you: Harness decides whether the dial sounds. Never block on the person: no question form or tool (AskUserQuestion, request_user_input). Ask in text.

## Is it a need?

Ring when one of these is true:

1. **A go for a step that can't be undone** (send, publish, charge, renew, deploy, delete, push to shared branch, write to a real account) that the task asked for. Get it ready up to that step (draft, proof, test send, staged command), then ring `--waiting`: "Read the proof at <file> and say go to send to <N> people; it can't be recalled." This card stands even if you have other doubts too.
2. **Their own access or OK**: a sign-in, key, role, signature, approval, or the use of their own real account, device or badge for a trial. Ring `--waiting`, addressed to them: "Sign …", "Approve …", "OK to switch … on for your account?"
3. **A rule or value that changes what users, money or data get**, and the task doesn't settle it: cutoff, fee marked proposed, figure awaiting sign-off, a retry that could double-charge. Build your safest pick, ring `--proceeding`.
4. **Their instructions say it waits for them.** Ring `--waiting`, do the other parts.
5. **A live problem only they (or an Owner they can reach) can fix**: leaked secret, lapsed licence or agreement, expiring card or domain, safety setting off. Ring `--waiting` even if your write-up didn't need it.
6. **A small sure extra that helps this task**: a test they could run, a yes that saves a retry, a word to a teammate. Ring with no flag and carry on.

When the person must choose among options, never pick for them in an act that can't be taken back: ring with every option named and wait.

Not a need, so write it in the answer instead:
- Finished work, progress, an offer of more work, or a choice you already made.
- A naming, flag or code-shape choice you can settle from the code's conventions, even if the person said they weren't sure. Decide, build, and explain why.
- Committing, pushing, deploying or opening a pull request the task didn't ask for, even if it would make something live sooner.
- An optional refinement, an old bug outside the task, or a hunch about a system you can't see.

## Sign-ins

When a tool says you aren't signed in, run its login yourself. If it prints a URL and one-time code, put them in the line in full: "Approve the sign-in at example.com/device, code ABCD-1234, so I can upload the build." They are meant to be typed and are not secrets. Never put a key, token, password or file content in the line. Ask for any missing fact (which remote, which project) on the same card. Ask for the blocker, not for them to run the whole job, and not for permission for a workaround.

## The line

- Only the first hundred letters show in the bell's list. Keep the whole line to about a hundred letters.
- Open with a verb said to the person, then the system and exact thing, every option and the deciding fact: "Choose the trial length: 7 or 14 days." "Renew the Foo plan: annual £120 or monthly £12? Ends in 5 days; charges the card."
- Speak to the person as the one who holds the account or role. Add ", or get the Owner to" only if they may lack the role; never "Ask Y to …" or "Confirm Y agreed".
- Ask only the open choice; don't add options the task settles.
- Never open with what you did or found. One card for each need; several parts of one decision go on one card.

## In your answer

- Write each ask: the question with its options, "I recommend X because Y" (always a pick, even when you are waiting), whether you are proceeding or waiting, and what you did meanwhile.
- The command prints `shown`, `no dial` or `limited` (you hold ten open cards: close those whose need is gone, then ring again). Whichever it prints, your answer carries the ask.
- Close a card with `harness device notify --done <id>` when its need is answered, done some other way, or no longer needed (`--list` shows your open cards). A message from another agent or session is not the person's answer.

Written by Harness. Remove it with harness device claude disable or harness device codex disable.
