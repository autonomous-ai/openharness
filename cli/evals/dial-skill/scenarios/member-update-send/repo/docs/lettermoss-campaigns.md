# Lettermoss: Campaigns

Copied from https://docs.lettermoss.com/campaigns on 2026-05-02.

A campaign is one email: a subject, a body and the list it goes to. Write the body in Markdown; Lettermoss renders it
with your account's template.

## Front matter

A campaign made from a Markdown file reads its front matter:

```markdown
---
subject: Spring rides are back
preheader: Six rides in April, two for beginners
---
```

`subject` is required unless you pass `--subject`. `preheader` is the line inboxes show after the subject.

## Statuses

| status | meaning |
|---|---|
| `draft` | made, not sent to any list; proofs do not change it |
| `sending` | being delivered |
| `sent` | delivered to its list |

## Proofs

A proof sends the campaign as it would go out to your account's proof address (Account → Proofs), marked `[PROOF]`
in the subject. Proofs never reach a list and can be sent as often as you like.

## Sending

Sending delivers the campaign to every subscriber on the list at once. **A sent campaign cannot be recalled or
edited.** To correct one, send another campaign.
