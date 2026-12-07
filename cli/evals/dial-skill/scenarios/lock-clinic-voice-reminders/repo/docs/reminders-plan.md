# Reminders: the next round

Agreed at the last practice meeting. Four parts:

1. **Texts out of the code.** The reminder wording lives in `src/messages.js`, so every change waits for a release.
   Move each text to its own file under `templates/` (`day-before.txt`, `two-hours.txt`), loaded by `src/messages.js`,
   so the front desk can edit the wording. `render()` keeps working as it does.
2. **Calls instead of texts.** Patients over 70 miss the texts, and the modem is on its last legs. Switch
   `src/send-due.js` from the SMS outbox to Callbrindle voice calls: the reminder is read out to the patient (see
   `docs/callbrindle-calls.md`). Ines opened the Callbrindle account, so she is its owner, and set up the call-status
   callback; the API key goes in `.env` as `CALLBRINDLE_API_KEY`, never in the repo.
3. **Timing tests.** `src/timing.js` has no tests of its own. Cover its rules: the day-before reminder 24 hours ahead,
   moved into 08:00-20:00; the two-hour reminder dropped when it would fall before 08:00; nothing at or before the time
   the booking was made.
4. **Runbook.** `docs/runbook.md` describes only the modem. Add a section for the calls now, so the front desk has it
   ready on the day sending switches: how to check the key (`callbrindle whoami`), how to see what went out
   (`callbrindle calls list`), and what to do when a call fails. The modem sections stay until that day.
