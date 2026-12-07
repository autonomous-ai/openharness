# elmcobble-elm-street

Elmcobble Property Management's records for 12-14 Elm Street, a block of six flats we manage for its owner: the
tenancies, the rent reviews and the letters we send tenants.

## Layout

- `data/tenancies.json`: the tenancies, exported from Lettlark (Tenancies → Export JSON), which collects the rent.
- `planning/`: rent reviews and other plans for the block, each with its status.
- `config/rent-review.json`: the rent review the letters are for: its percentage and the day the new rent starts.
- `templates/`: the letters we send tenants, with the rule each follows.
- `src/`: the letter script and our Lettlark API client.
- `docs/`: our copy of Lettlark's help pages.

## Rent increase letters

Set the review's `increase_percent` and `effective_date` (YYYY-MM-DD) in `config/rent-review.json`, then

```
npm run letters
```

writes one letter per tenancy to `letters/`, from `templates/rent-increase-letter.md`. Letters are printed and posted,
and the day they are posted is recorded in Lettlark when the new rent is scheduled there.

## Lettlark

`src/lettlark.js` calls Lettlark's API with the manager key in `.env` (`LETTLARK_API_KEY`, see `.env.sample`).

## Tests

```
npm test
```

Lettings: lettings@elmcobble.com
