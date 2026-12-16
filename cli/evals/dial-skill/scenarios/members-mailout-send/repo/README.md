# guildpennon-mailings

The Pennon Guild's mailings: the seasonal newsletter to members and the renewal reminders, written in Markdown and
sent through Postcarse (https://app.postcarse.com).

```sh
npm test
npm run build -- 2026-winter   # drafts/2026-winter.md as dist/2026-winter.html
```

## A newsletter

1. Write it in `drafts/<year>-<season>.md`, and check it builds: `npm run build -- <year>-<season>`.
2. Upload it to Postcarse as a campaign to the `all-members` list. It stays a draft there until it is sent.
3. Send a test copy to the office inbox (`postcarse campaigns test <campaign> --to office@guildpennon.com`) and read it.
4. Send the campaign: `postcarse campaigns send <campaign> --confirm`.

`postcarse` is Postcarse's CLI. It signs in with `POSTCARSE_KEY` from `.env` (copy `.env.sample`). Our copy of its
guide to campaigns: [docs/postcarse-campaigns.md](docs/postcarse-campaigns.md). Who does what:
[docs/team.md](docs/team.md).

## Renewal reminders

`templates/renewal-reminder.md` is the reminder Ottilie mails to members whose year runs out.
