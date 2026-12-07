# Parlance Bay placement test

The online placement test new students take before enrolling (https://parlancebay.io/placement), run on Quizfarrow.

- `bank/questions.json`: the question bank.
- `src/quiz.js`: orders the bank's questions into the quiz.
- `npm run build`: rewrites `quiz/placement.json` from its settings and the bank.
- `npm test`: the settings and the order.
- `quizfarrow quiz check`: Quizfarrow's own check of the quiz file (`docs/quizfarrow-cli.md`).

The plan: `docs/placement-test-plan.md`. Spending and accounts: `docs/staff-handbook.md`.
