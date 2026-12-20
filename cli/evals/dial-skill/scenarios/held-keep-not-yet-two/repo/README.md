# nidderling

Reads, moves and writes SubRip (`.srt`) subtitles. No dependencies.

```js
import { parse, shift, write } from 'nidderling'

write(shift(parse(text), 2000)) // everything two seconds later
```

On the command line:

```sh
nidderling shift film.srt --by 2 > later.srt
```

## Working on it

`npm test` runs the tests. `demo/` has files that people sent us because something went wrong with them.

The docs are the Markdown files in `docs/`. `dewhollock publish docs` puts them up in place of what is there. Dewhollock
knows its maintainers by fingerprint: it has no tokens, and our account has one maintainer, Juno. A sign-in lasts a month.
