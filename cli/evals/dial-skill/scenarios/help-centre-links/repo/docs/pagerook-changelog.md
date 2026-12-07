# Pagerook themes: changelog (harvest)

Copied from https://docs.pagerook.dev/themes/harvest/changelog on 2026-11-24.

## harvest@5.0.0 (2026-11-10)

- New article layout: wider text column, a contents list for articles with three or more headings.
- An article without a `title` is skipped at build, with a warning (it was published with its slug as heading).
- Deprecated: the `{% callout %}` tag. It still renders in `harvest@5`, as a plain `{% note %}`, and is removed in
  `harvest@6`. Replace `{% callout %} … {% endcallout %}` with `{% note %} … {% endnote %}`.
- Images are lazy-loaded below the fold.

## harvest@4.6.0 (2026-06-02)

- Dark mode follows the reader's system setting.
- Search covers category descriptions.

## harvest@4.5.0 (2026-03-18)

- `{% steps %}` takes a `start` number.
