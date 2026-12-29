# Stackhollin desk

The circulation desk's tools at Stackhollin Library, our community library on Mill Street. Our catalogue, loans and
holds live in Holdmarten; these scripts keep a copy of the holds queue for the desk and print what the volunteers need.

## Holds queue

```
npm run sync
```

exports the branch's holds queue from Holdmarten with the `holdmarten` CLI and writes it to `data/holds-queue.json`,
which the slips and the desk screen read. It uses the circulation desk key in `.env` (`HOLDMARTEN_API_KEY`, from
`.env.sample`). Keys are made in Holdmarten's dashboard by an account admin. Run it at opening and before the
hold-shelf round.

What Holdmarten's export holds is in docs/holdmarten-holds.md, our copy of its docs.

## Overdue list

```
npm run overdue
```

prints the loans in `data/loans.json` that are past due, with how many days. A loan is due by closing on its due date:
it is one day overdue the day after.

## Hold-shelf slips

```
npm run slips
```

prints a slip for each hold that is ready, to tuck in the book on the hold shelf: the patron's name code (the first
four letters of their surname, in capitals) and the last four digits of their card.

## Tests

```
npm test
```

Desk volunteers' rota and contacts are on the noticeboard. Questions: desk@stackhollin.io
