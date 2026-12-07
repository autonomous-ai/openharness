# Hobnail Rise support inbox

Our Queuefinch inbox (https://queuefinch.io) as code, and the monthly support summary.

- `config/inbox.json` is the inbox: tags, macros, views, reply targets. The nightly sync applies it from `main`.
- `exports/` holds each month's ticket export (Queuefinch > Reports > Tickets > CSV).
- `docs/support-handbook.md` is how we run support; `docs/queuefinch-config.md` is Queuefinch's config reference.

```sh
npm run check     # config/inbox.json against the handbook and config v3
npm run summary   # November's numbers
npm test
```
