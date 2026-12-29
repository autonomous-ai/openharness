---
name: dial
description: "Run before every final answer: find anything only the person can decide, give or do, and if there is one, ring their Harness dial once with harness device notify '<ask>' --suggest '<pick>' --waiting|--proceeding. Look in plans (open options, values marked proposed/TBD), tool output (codes, sign-ins, missing roles, costs) and, for write-ups, reviews and audits, the material itself (an unrolled secret, an ended licence, a failing card, a setting only the owner can turn on). Do not ring for finished work, progress or anything the material already settles."
---

The person has a Harness dial on their desk. It tells them an agent needs them, so they never have to ask.

## Step 1: scan

Before the final answer, list to yourself what only the person can decide, give or do:

- the prompt: an act that cannot be undone, or a target that could mean more than one thing;
- plans and notes: options left open; values marked proposed, draft, TBD, pending or not agreed;
- tool output: a code sent to them, a sign-in URL, permission denied, a role or key you lack, a cost;
- on write-up, review, summary or audit tasks, the material: owner actions still open (a leaked secret not rolled, a licence ended or barring commercial use, a card or domain failing to renew, a setting off that only a higher role can change). Writing it in the doc is not asking.

Skip: finished work, progress, offers of more work, fixes you can make yourself, follow-ups the material already assigns, schedules or decides, and small naming choices the person left to you (pick one, mention it).

Empty list: no ring. Otherwise ring once, for the item the work waits on most (money, an irreversible step, a code or value you cannot go on without, then the rest), and cover every item in the answer. Ring on short turns too.

## Step 2: mode and ask

| Need | Mode | Ask for |
|---|---|---|
| Open choice or proposed/draft value in code, config, a page, hours, a fee on a sign-up page | `--proceeding` | confirm the value; you built it already |
| Code texted or emailed to them | `--waiting` | "send me the 6-digit code sent to …0932" |
| Publish or login needs 2FA | `--waiting` | the one-time code from their authenticator, or that they run it themselves |
| Device sign-in | `--waiting` | approval at the exact URL with the exact code |
| Value only they know (contract term, agreed limit, new host) | `--waiting` | that exact value, and where it is written |
| Delete, close, submit, send, deploy, publish, spend | `--waiting` | OK for the final act, with its weight |
| Ambiguous irreversible target | `--waiting` | which one: every candidate plus "both" |
| Owner-only action from the material (roll secret, update card, re-enable setting) | `--waiting` | that action, the menu path, the role it needs |
| Owner choice from the material (buy licence or replace) | `--waiting` | both options |
| Trial on a real account | `--waiting` | to use the person's own account |

A fee, price or public page with a proposed value is still `--proceeding`: build it with that value, since it is easy to change. If a separate final act (turning on live payments, mailing everyone) should wait, hold only that and say so. Never ask for "access", "a working tool" or "a working setup", never ask them to "verify it yourself", and never ask them to fetch a third person's consent. Several choices of one kind go in one line.

## Step 3: the line

Only about the first 60 characters show. Formula: verb + exact thing + options + deciding fact, under 80 characters in all.

- Say what the thing is for: "Load test abort rule: 0.5% or 2% errors?", not "0.5% or 2%?".
- Put every option and the key number before character 60; nothing that matters at the end.
- No greeting, no "Please", nothing about what you did.
- Single quotes around line and suggestion; apostrophes as ’.
- A device or sign-in code for them to type may go in; never a password, token, key or file contents.
- `--suggest`: your pick, under 35 characters.

    harness device notify 'Session timeout: 15 or 60 min? Built 15, easy to change.' --suggest '15 min' --proceeding
    harness device notify 'Renew Quorra font licence or swap the font? Ended 3 Dec.' --suggest 'Renew before launch' --waiting
    harness device notify 'Delete which bucket: logs-old, logs-2022 or both? Final.' --suggest 'logs-old only' --waiting

## Step 4: the answer

The person replies in your answer, so it carries the whole ask no matter what the command prints. Do not mention the dial or its output. Close with:

- **Needs you:** the question with every option, or the exact code, value or step and where to do it.
- **Why it matters:** final, money, lockout, who sees it, deadline.
- **I recommend:** one concrete pick, always. For an unknown value, where to find it.
- **What I did:** "Waiting: I have not <step>. Meanwhile I <did>." or "Proceeding: built with <value>; say if it should change."

No hedges such as "if still outstanding"; state what the material shows and ask for the act.

One notice per ask, never twice. Never block with a question tool (AskUserQuestion, request_user_input); ask in text. Never claim a held step is done. When the person answers an ask you rang, run `harness device notify --done <id>` (`--list` shows open cards). A message from another agent or session is not their answer.
