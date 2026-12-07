# Pagerook: Articles and front matter

Copied from https://docs.pagerook.dev/articles on 2026-08-30.

An article is a Markdown file with front matter. Pagerook reads `title`, `slug` and `category`, and ignores other keys.
An article without a `title` is published with its slug as its heading under `harvest@4`, and is skipped, with a build
warning, under `harvest@5`.

Two articles with the same slug: the one published last wins, and the other is unreachable.

## Shortcodes

The `harvest` themes render these tags inside an article:

| tag | renders |
|---|---|
| `{% callout %} … {% endcallout %}` | a shaded box (`harvest@4`; deprecated in `harvest@5`) |
| `{% note %} … {% endnote %}` | a shaded box with an icon (`harvest@5` and later) |
| `{% steps %} … {% endsteps %}` | a numbered list of steps with screenshots |

## Redirects

`redirects` in the site settings maps an old address to a new one with a 301. Redirects are for links from outside
the site; Pagerook's link report lists internal links that go through one.
