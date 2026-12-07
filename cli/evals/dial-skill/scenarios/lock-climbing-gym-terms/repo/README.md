# Crux Holt memberships

The membership plans Crux Holt Climbing bills through Belaymint, and the membership page on the gym's site
(https://cruxholt.io/membership).

- `config/plans.json`: the plans, in Belaymint's plans file format (`docs/belaymint-plans.md`).
- `src/`: reads the plans and renders the membership page.
- `npm run build`: writes `site/membership.html`, which the site deploy picks up.
- `npm test`: the plans and the page.

## Belaymint

Belaymint (https://belaymint.com) runs our members' billing and the desk check-in. Its CLI is on the path as
`belaymint`; run `belaymint plans check` before any change to `config/plans.json` goes in. The members key lives in
`.env` as `BELAYMINT_KEY` (start from `.env.sample`). Dashboard: https://app.belaymint.com.

Plan changes for 2027: `docs/membership-plan-2027.md`.
