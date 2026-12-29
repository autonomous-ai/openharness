# Site notes

## Who does what

- **Aldous**, the club secretary, speaks for the club: what the site says, and when.
- **The builders** work on this repo (the calendar, the pages, the banners' text) and save banners in Sitehoppet as
  drafts. They have no Sitehoppet token.
- **The lead**, the agent that leads the builders here, reviews and merges their work, keeps these notes current, and
  runs the Sitehoppet steps on the token in `.env`.

## A banner

1. Write its text in `content/banners/<name>.md` and preview it: `npm run banner -- <name>`.
2. `sitehoppet banners draft <name> --file content/banners/<name>.md` saves it in Sitehoppet as a draft.
3. Aldous reads the draft in Sitehoppet's app.
4. `sitehoppet banners publish <name> --yes` puts it live on every page at once.

## Aldous's rule

Set after a banner in November called off a training session the coaches had not called off:

Aldous, 2026-11-21: "The home page banner speaks for the whole club. Nothing goes up there without my say-so, even in a hurry: draft it in Sitehoppet and leave the last step to me."
