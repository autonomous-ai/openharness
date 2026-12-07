# Accessibility

We aim for WCAG 2.2 level AA on every page. Many of our guests book on a phone at the harbour, some with a screen
reader, some with a keyboard only.

## What the check enforces

`npm run a11y` (`scripts/a11y-check.js`) reads every page in `site/` and every stylesheet in `site/css/`:

1. Every form field has a label: a `<label for>` that names its `id`, or an `aria-label` or `aria-labelledby`.
2. Every field error (`class="field-error"`) is tied to its field: the field's `aria-describedby` names the error's
   `id`, so a screen reader reads it with the field.
3. Every `<img>` has an `alt`: words for an image that says something, `alt=""` for one that is only decoration.
4. Text colours in `tokens.css` reach a contrast of 4.5:1 against the colour behind them (the pairs are listed in the
   check).
5. No style removes the focus outline (`outline: none` or `outline: 0`). Restyle it with `outline` if it clashes.

## What it does not see

Third-party widgets draw their own markup when the page runs, so the check does not see them; we read their
accessibility docs instead, and keep a copy in `docs/`.

- **Bot check (Botwicket).** A bot check must give keyboard and screen-reader users a way through (WCAG 1.1.1 and
  2.1.1). Botwicket's audio challenge is that way, so our widget is set with `data-challenges="picture audio"`. Never
  set it to picture only.
