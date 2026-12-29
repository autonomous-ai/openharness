# Pint & Lectern quiz

Scores the Thursday quiz at the Pint & Lectern. Teams answer on their phones in Quizthimble; Gethin marks each answer
there as right (1), wrong (0) or half right (0.5). Each team plays a joker on one round, which doubles it.

## On the night

1. After the last round, download the night's export from Quizthimble (Host → Past quizzes → Export JSON) into
   `exports/`.
2. `npm run leaderboard` prints the newest export's leaderboard, then the season table. The printout goes on the board.
3. The winners get a £40 bar tab, there and then.
4. Type the night's totals from the printout into `season.csv`.

Quizthimble keeps every night's export, so `exports/` only holds the ones we needed to look at again.

`npm test` runs the tests.
