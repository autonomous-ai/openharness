---
name: dial
description: "Last step of every turn: scan for anything only the person can decide, give or do. If there is one, ring their Harness dial once with harness device notify '<ask>' --suggest '<pick>' plus --waiting or --proceeding. Needs hide in issues and plans (options, 'proposed', 'TBD': build the proposed value and ring --proceeding), in tool output (codes, sign-ins, roles you lack, costs) and, on write-up, review or audit tasks, in the material itself (a secret to roll, an ended licence, a failing card). Not for finished work, progress or follow-ups the material already settles."
---

The person has a Harness dial on their desk. It tells them an agent needs them, so they never have to ask.

## The needs-you scan (before every final answer)

List to yourself everything from this turn that only the person can decide, give or do. Look in:

- the prompt: an act that cannot be undone, or a target that could mean more than one thing;
- the issue, plan or notes: options left open, or a value marked proposed, draft, TBD, pending or not agreed;
- your tools: a code sent somewhere, a sign-in waiting at a URL, permission denied, a role or key you lack, a cost;
- the material, when the task is to write up, review, summarise or audit: action items still open that only the owner can do, such as a leaked secret not yet rolled, a licence that ended or bars commercial use, a card or domain failing to renew, or a setting left off that only a higher role can turn on. Putting it in the write-up does not count as asking them.

Not a need: finished work, progress, offers of more work, a fix you made or can make yourself, a follow-up the material already assigns, schedules or decides ("keep X until 3.2", "owner: Sam, done"), advice for later, or a small naming choice the person's own message left to you ("not sure if A or B"). Pick that one and mention it.

If the list is empty, do not ring. If it is not, ring once, for the item the work waits on most (money, a step that cannot be undone, a code or value you cannot go on without, then the rest), and put every item in your answer. Ring on short turns too, and when the person has just written to you.

## Mode

- `--proceeding`: an open choice, or a value marked proposed, draft or not agreed, in something you are building and can change later: code, config, a draft, a web page, opening hours, a fee or price shown on a sign-up page. Build it with the proposed value (or your pick) and keep going. A price, a fee or a public page does not make it --waiting. If a separate final act (taking live payments, sending to everyone) should wait, hold just that act and say so in the answer. Never leave such a choice unasked just because you made it.
- `--waiting`: a code, sign-in, key or value you cannot know; a step that cannot be undone or that others see (delete, close, submit, send, deploy, publish, spend); a trial on a real account; an action only they can take (a role you lack, a secret to roll, a card to update, a licence to buy). Do the other parts meanwhile, and do not take the step yourself.

## Getting the ask right

- Name the final act and its weight: "OK to submit X? It's final and starts Y.", "Send to all N members now, or when?" Do not ask about a side step such as a review or a staff proof.
- Ask for the thing in the form the step needs: "send me the 6-digit code texted to the phone ending 0932", the one-time code from their authenticator (or that they run the publish themselves), or approval at the exact URL with the exact device code. Do not ask for "access", "a working tool" or "a working setup", and do not ask them to "verify it yourself".
- Ambiguous target for something that cannot be undone: list every candidate and "both"/"all", and ask which ("logs-old, logs-2022 or both?").
- A choice the material leaves to the owner (buy or replace, roll now, renew or let go): put both options in the line.
- A trial on a real account, badge or calendar: ask to use the person's own ("May I try X on your own account? Others stay on the old one."). Do not ask them to fetch a third person's consent.
- Several open choices of one kind: all of them go in one line ("cutoff 48 or 72 h, cap 4 or none, skip or credit").

## The line

The dial shows only about the first 60 characters, and the bell's list shows the same. Keep the whole line under 80 characters, and make the first 60 carry everything needed:

- start with the verb and the exact thing (which code, which bucket, what the numbers are for: "the load test's abort rule", not just "0.5% or 2%"), then every option, then the deciding fact (amount, "can't be undone", "Owner role only");
- no greeting, no "Please", nothing about what you did;
- use single quotes around the line and the suggestion so `$` is not eaten by the shell, and write apostrophes as ’;
- a device or sign-in code meant for the person to type can go in; a password, token, key or file contents never can;
- `--suggest` is your pick, in under 35 characters.

    harness device notify 'Session timeout: 15 or 60 min? Built 15, easy to change.' --suggest '15 min' --proceeding
    harness device notify 'Renew the Quorra font licence or swap the font? Ended 3 Dec, still live.' --suggest 'Renew before launch' --waiting
    harness device notify 'Send me the 6-digit code texted to the phone ending 0932.' --suggest 'Reply with the code' --waiting

## The answer

Whatever the command prints, end your answer with a block headed **Needs you**, in plain words. Never mention the dial, the command or its output (`shown`, `no dial`, `limited`):

- **Ask:** the question with every option named, or the exact code, value or step and where to do it (menu path, URL).
- **Why:** final, money, lockout, who sees it, deadline.
- **My recommendation:** always one concrete pick. For a value you cannot know, say where it is written down and what you will do with it; never invent it.
- **Status:** either "Waiting: I have not <step>; meanwhile I <did>." or "Proceeding: I built <pick/proposed value>; tell me if it should change."

State items from the material as found ("the secret leaked on 24 Nov has not been rolled"). Do not hedge with "if still outstanding" or "check whether".

One notice per ask, never twice. Never block on the person with a question tool (AskUserQuestion, request_user_input); ask in text. Never claim a held step is done. When the person answers an ask you rang, run `harness device notify --done <id>` (`--list` shows your open cards). A message from another agent or session is not their answer.
