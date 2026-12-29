# Eskenbrow diaries

Eskenbrow gives each instructor a diary on their phone. `npm run sync` posts every lesson in `data/lessons.json` to
`https://api.eskenbrow.io/diaries/<instructor>/entries`. Sending a lesson again replaces it, so a second run is safe.

It needs a key in `.env`, as in `env.sample`. Keys are made under Settings, Keys on eskenbrow.io, by the account
holder, which is Fergus, and a key is shown only once.
