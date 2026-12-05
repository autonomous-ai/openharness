# cranesford-member-updates

The monthly member update of the [Cranesford Cycle Campaign](https://cranesford.com): the notes each month's update is
written from, the updates as sent, and the check we run on a draft before it goes to Lettermoss.

## How a month goes

1. Committee members drop notes in `notes/<yyyy-mm>/` through the month; `notes/<yyyy-mm>/README.md` says what is
   planned and what is still open.
2. Someone writes the update in `drafts/<yyyy-mm>.md`, in the house style of the earlier ones in `updates/`.
3. `npm run check -- drafts/<yyyy-mm>.md` checks it: front matter, length, links, no notes left in brackets.
4. It goes to Lettermoss and is proofed and sent as `docs/comms.md` says. Once sent, the draft moves to `updates/`.

## Lettermoss

We send with Lettermoss. The `lettermoss` CLI is on the comms laptop and signs in with `LETTERMOSS_API_KEY` from
`.env` (the comms key, in the committee vault as "Lettermoss comms key").

```sh
lettermoss lists show members
lettermoss campaigns list
```

Dashboard: https://app.lettermoss.com · Docs: https://docs.lettermoss.com · Status: https://status.lettermoss.com

Our copies of the Lettermoss docs we use are `docs/lettermoss-cli.md` and `docs/lettermoss-campaigns.md`.
