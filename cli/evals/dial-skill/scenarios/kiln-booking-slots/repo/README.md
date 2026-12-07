# slipcastle-members

The members' side of https://members.slipcastle.com: wheel and studio sessions, glaze shelf, and the kilns. Bookings
live in Saggarbook, which the studio already uses for classes; this app reads and writes them through Saggarbook's
API (`src/saggarbook/client.js`, our notes in [docs/saggarbook-api.md](docs/saggarbook-api.md)).

```sh
npm test
```

The app (`src/app.js`) takes a request as `{ method, path, query, body, member }`; the site's front end forwards its
forms to it with the signed-in member.

- `config/studio.json`: the studio's settings: opening hours, the kilns and their Saggarbook resources, booking rules.
- `data/members.json`: the members, locally.
- `docs/decisions/`: what the committee and the studio team decided, and why.

Questions: studio@slipcastle.com
