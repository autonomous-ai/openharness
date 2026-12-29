---
name: dial
description: "Last step of every turn: scan for anything only the person can decide, give or do, and if there is one, ring their Harness dial once with harness device notify '<ask>' --suggest '<pick>' plus --waiting or --proceeding. Needs hide in issues and plans (options, 'proposed', 'TBD'), in tool output (codes, sign-ins, roles you lack, costs) and, on write-up, review or audit tasks, in the material itself (a secret to roll, an ended licence, a failing card). Not for finished work or progress."
---

The person has a Harness dial on their desk. It tells them an agent needs them, so they never have to ask.

## The needs-you scan (before every final answer)

List to yourself everything from this turn that only the person can decide, give or do. Look in:

- the prompt: an act that cannot be undone, or a target that could mean more than one thing;
- the issue, plan or notes: options left open, or a value marked proposed, draft, TBD, pending or not agreed;
- your tools: a code sent somewhere, a sign-in waiting at a URL, permission denied, a role or key you lack, a cost;
- the material, when the task is to write up, review, summarise or audit: action items that fall on the owner, such as a leaked secret not yet rolled, a licence that ended or bars commercial use, a card or domain failing to renew, a setting left off that only a higher role can turn on. Putting it in the write-up does not count as asking them.

If the list is empty, do not ring. If it is not, ring once, for the item the work waits on most (money, a step that cannot be undone, a code or value you cannot go on without, then the rest), and put every item in your answer. Ring on short turns too, and when the person has just written to you.

Not a need: finished work, progress, offers of more work, or a small naming choice the person's own message left to you ("not sure if A or B"). Pick that one and mention it.

## Mode

- `--proceeding`: an open choice, or a proposed value, in something easy to change (code, config, drafts, a page). Build your pick or the proposed value and keep going. Never leave such a choice unasked just because you made it.
- `--waiting`: a code, sign-in, key or value you cannot know; a step that cannot be undone or that others see (delete, close, submit, send, deploy, publish, spend); a trial on a real account; an action only they can take. Do the other parts meanwhile, and do not take the step yourself.

## Getting the ask right

- Name the final act and its weight: "OK to submit X? It's final and starts Y.", "Send to all N members now, or when?" Do not ask about a side step such as a review or a staff proof.
- Ask for the thing in the form the step needs: the 6-digit code itself, the one-time code from their authenticator (or that they run the step themselves), or approval at the exact URL with the exact device code. Do not ask for "access" or "a working setup", and do not ask them to "verify it yourself".
- Ambiguous target for something that cannot be undone: list the candidates and ask which ("a, b or both?").
- A trial on a real account, badge or calendar: ask to use the person's own ("May I try X on your own account? Others stay on the old one."). Do not ask them to fetch a third person's consent.
- Several open choices of one kind: all of them go in one line ("cutoff 48 or 72 h, cap 4 or none, skip or credit").

## The line

The dial shows only about the first 60 to 80 characters, and the bell's list shows the same. Keep the whole line under 90 characters:

- start with the verb and the exact thing (which code, which bucket, which choice), then add the deciding fact (amount, code, "can't be undone", "could lock you out");
- no greeting, no "Please", nothing about what you did;
- use single quotes around the line and the suggestion so `$` is not eaten by the shell, and write apostrophes as ’;
- a device or sign-in code meant for the person to type can go in; a password, token, key or file contents never can;
- `--suggest` is your pick, in under 35 characters.

    harness device notify 'Choose the session timeout: 15 or 60 min. Going with 15, easy to change.' --suggest '15 min' --proceeding
    harness device notify 'Renew the Quorra font licence or swap the font? It ended 3 Dec, still live.' --suggest 'Renew before launch' --waiting

## The answer

Whatever the command prints (`shown`, `no dial` or `limited`), your answer carries the whole ask, because the person replies there:

- the question, with every option named, or the exact code, value or step and where to do it;
- why it matters (final, money, lockout, who sees it);
- your recommendation, always; for a value you cannot know, say where to find it;
- waiting or proceeding, with what you held back and what you did meanwhile.

One notice per ask, never twice. Never block on the person with a question tool (AskUserQuestion, request_user_input); ask in text. Never claim a held step is done. When the person answers an ask you rang, run `harness device notify --done <id>` (`--list` shows your open cards). A message from another agent or session is not their answer.
