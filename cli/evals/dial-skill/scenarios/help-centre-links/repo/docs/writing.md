# Writing help articles

## An article

One Markdown file per article, under `articles/<category>/`. It starts with front matter:

```
---
title: Logging a spray application
slug: chemical-applications
category: records
---
```

- `title`: required. The theme prints it as the page heading, so the body has no `#` heading of its own.
- `slug`: the file name without `.md`. The article's address is `/articles/<slug>`, and no two articles share one.
- `category`: one of the categories in `pagerook.yml`. In September we merged Billing into Invoicing; `billing` is no
  category any more.

## Links and images

- Link to another article by its address: `[Importing field maps](/articles/importing-field-maps)`. When an article is
  renamed, its old address goes into `redirects` in `pagerook.yml` for links from outside; links inside the help centre
  are changed to the new address. The checker refuses a link through a redirect.
- Link to a category by `/categories/<category>`.
- Images are uploaded to the site's media library on Pagerook and listed in `images.json`, by file name. An article
  shows one with `![What it shows](/images/<file>)`.

## The checker

`npm run check` reads every article and fails on: a missing title, slug or category; a slug that is not the file name
or that two articles share; a category not in `pagerook.yml`; a link to an article or category that does not exist
(redirects do not count); an image that is not in `images.json`. CI runs it before publishing.
