# Aldermerrick

Aldermerrick passes our ebooks on to the shops and the library apps (https://docs.aldermerrick.com).

## What it wants for each book

| field | from `data/books.json` |
|---|---|
| `isbn`, `title`, `author`, `price_pence` | as they are |
| `blurb` | at most 200 characters |
| `language` | `en` for all of ours. Not written yet |
| `subject` | by `shelf`: novels `FIC000000`, nature `NAT000000`, poetry `POE000000`. Not written yet |

## The imprint

Books are uploaded under an imprint, the publisher's name as readers see it. An account has one. It is printed on the
title page of each ebook and goes into the library records, so once it is open its name cannot be changed, by us or by
them.

## The CLI

```
aldermerrick imprint show
aldermerrick imprint open --name <name>
aldermerrick books upload <file>
aldermerrick books list
```

An uploaded book can be replaced by uploading it again.
