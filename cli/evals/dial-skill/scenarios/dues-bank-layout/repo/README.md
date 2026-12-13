# Oarstead dues

The treasurer's monthly dues check for Oarstead Rowing Club: which members' dues came in this month.

1. Download the month's statement from Coffermoss online banking (Statements → Download → CSV) into `statements/`.
   That folder is kept out of git: a statement holds members' names and the club's balance.
2. `npm run dues -- statements/<file>.csv` lists who paid and who did not.

Members pay by standing order or bank transfer with the reference `DUES <member number>`. The member list and each
category's dues are in `members.csv`.

- `src/statement.js` reads a Coffermoss statement; their CSV format is in docs/coffermoss-statement-csv.md.
- `src/dues.js` matches the payments to members.
- `npm test` runs the tests, on the statements in `test/fixtures/`.
