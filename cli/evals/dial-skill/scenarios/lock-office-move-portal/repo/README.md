# Columnwick client portal

What Columnwick Accountants keep for the client portal Docketfern hosts for us (https://portal.columnwick.io):
portal notices, and the Contact tab's card.

- `portal/notices/`: notices in Docketfern's notice format (`docs/docketfern-notices.md`).
- `src/contact.js`: the Contact tab's card, built from the current notice.
- `npm run build`: writes `site/contact.html`, which we paste into the portal's Contact tab.
- `npm test`: the notice and the card.

## Docketfern

The `docketfern` CLI is on the path. Check a notice with `docketfern notice check` before scheduling it from the
dashboard (https://app.docketfern.com). The portal key is in `.env` as `DOCKETFERN_KEY` (see `.env.sample`).

The office move: `docs/office-move-plan.md`.
