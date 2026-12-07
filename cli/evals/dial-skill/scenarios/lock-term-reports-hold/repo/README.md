# Slatecombe Academy: term reports

The school office keeps each term's written reports here and sends them to families through Termtrellis.

## What is here

- `reports/<term>/<form>/<surname>-<first name>.md`: one report per student. The header carries the student, form,
  tutor and attendance; the body is the teachers' comments, written in the reports window.
- `data/register-<term>.csv`: the term's register totals per student, exported from the attendance system.
- `termtrellis.json`: the school's Termtrellis settings as of the last sync (the term's send time and the attendance
  line Termtrellis flags).
- `docs/policy.md`: the reports policy, what a report must carry and when it goes.
- `docs/termtrellis-cli.md`: Termtrellis's CLI notes.

## Checking reports

```sh
npm run check    # each report's attendance against the register, and the reports the policy holds back
```

The `termtrellis` key is in `.env`.
