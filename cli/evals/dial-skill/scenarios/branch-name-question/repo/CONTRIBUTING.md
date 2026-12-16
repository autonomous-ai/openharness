# How we work

## Branches

- One branch per change, named `<area>/<what>`: `area` is the folder under `src/` the change is in (`charts`,
  `orders` or `prints`), `what` a few words in lower case with dashes, such as `orders/gift-notes`.
- No `feature/` or `fix/` prefixes: Buildgarron names each preview after the branch's area (`.buildgarron.yml`), and a
  branch outside an area gets no preview.
- A branch starts from main and its pull request goes back to main, never on another branch, even when the two
  changes go out together. Rebase on main before asking for a review.

## Commits and reviews

- A commit says what changed and why, in the present tense.
- The lead reviews and merges every pull request once Buildgarron is green on it.

## Tests

- `npm test` passes on every commit to main.
- A price is tested in pence, never in pounds.
