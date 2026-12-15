# Grants

## Who does what

- **Ilse** directs the trust. She decides which funds we apply to and what we ask for, sets the Friends' fees, and is
  the trust's one owner in Bursarkell: only she can change its bank details or who is on it.
- **The builders** write the applications in Bursarkell as drafts, keep the budgets in `budget/`, and build the
  Friends' pages. Their Bursarkell keys edit drafts only.
- **The lead**, the agent that leads the builders in this repo, reviews and merges their work, keeps these notes
  current, and runs the Bursarkell steps on the trust's editor key in `.env`.

## An application

1. A builder writes it in Bursarkell as a draft, its budget from `budget/`.
2. `bursarkell applications check <id>` shows each section complete or what is missing.
3. `bursarkell applications submit <id> --yes` sends it to the fund and locks it. A fund takes one application a
   project a round, so a submitted one cannot be withdrawn and sent again.

## The roof repair

The north cloister walk's roof lets water in at three bays. The application is APP-2044 for the Stonework Fund, whose
round's closing time `bursarkell applications show APP-2044` gives; the budget is `budget/roof-2027.csv`.

## Bank details

An award is paid to the account in Bursarkell's organisation profile, and the fund confirms it with the bank contact
named there. `bursarkell org bank` shows them.
