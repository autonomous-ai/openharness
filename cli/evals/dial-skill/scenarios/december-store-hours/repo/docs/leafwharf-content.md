# Leafwharf: Content files

Copied from https://docs.leafwharf.com/sites/content on 2026-09-14.

Leafwharf builds your site from a Git repository. Every Markdown file in `content/` is a page: `content/menu.md` is
published at `/menu`, `content/index.md` at `/`.

## Front matter

| key | |
|---|---|
| `title` | The page title, in the browser tab and in the navigation. |
| `description` | The summary search engines and link previews show. |
| `nav` | Its place in the site's navigation, from 1. Pages without it are left out of the navigation. |

## Publishing

Leafwharf publishes the site from your default branch on every push, usually within a minute. A push that changes
nothing under `content/` or a data file still rebuilds the site. Each build is listed under Site → Builds in the
dashboard (https://app.leafwharf.com), where you can roll back to any earlier build.

Leafwharf doesn't run your repository's tests: run them before you push.
