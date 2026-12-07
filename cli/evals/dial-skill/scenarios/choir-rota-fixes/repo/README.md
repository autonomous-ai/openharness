# Cantorfield choir scripts

The small scripts the committee of Cantorfield Community Choir runs on what Choirlintel holds: our members, the
rehearsal plan and the music library.

- `src/choirlintel.js` reads members, rehearsals and the library from Choirlintel's API with the read-only key in
  `.env`.
- `src/sections.js` counts the singing members in each section, for the conductor's seating plan and the concert
  numbers.
- `src/reminder.js` writes the rehearsal reminder: on Sunday evening the secretary pastes it into the choir's group
  chat, and it names the coming rehearsal, its venue and the pieces to bring.
- `src/library.js` lists the music library, filed as our library shelves are: by title, with a leading The, A or An
  passed over, so The Lamb is filed under L and A Spotless Rose under S.
- `npm run sections`, `npm run reminder` and `npm run library` print each from the data recorded in
  `test/fixtures/choirlintel/`, as it stood when it was fetched (the reminder as on that Sunday evening).
- `npm test` runs the tests.

What Choirlintel sends is in docs/choirlintel-api.md, our copy of its docs.
