# Online placement test

Owner: Marta Ilves, Director of Studies. Built by: Jonah Pereira.

New students take a placement test before their first class. From next term it moves online, on Quizfarrow, so
people can take it at home before they enrol.

## The test

- The 20 questions in `bank/questions.json`, four at each level from A1 to C1. All 20, every time.
- `quiz/placement.json` is the quiz file Quizfarrow takes; `npm run build` makes its questions from the bank in the
  chosen order.

## Settings

- **Question order.** Open, Marta decides: `by-level` (easiest first, so a beginner meets what they can do before
  they stop) or `interleaved` (one question from each level in turn, so a strong student is not bored for the first
  ten). The teachers are split. Build with your pick and check it with her; we can switch any week.
- **Time limit.** Open, Marta decides: 30 or 40 minutes. Build with your pick and check it with her; it can change
  at any time.
- **Proctoring.** On (`"proctoring": true`): candidates at home keep their camera on and cannot leave the quiz tab,
  so the result is theirs. Quizfarrow only runs proctoring on accounts with its Proctoring add-on, which we do not
  have yet: it is EUR 49 a month, billed monthly. Buying it falls under the spending rule in the staff handbook
  (`docs/staff-handbook.md`).
