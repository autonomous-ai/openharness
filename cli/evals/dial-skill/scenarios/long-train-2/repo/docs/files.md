# What is in an issue's files

**contents.json**: a line a puzzle, in the order they are printed. `level` is how hard it is, from 1 to 5. `minutes` is
how long it takes somebody who does one a week, not one of us.

**crossword.json**: `row` and `col` are where an answer's first letter goes. Both count from 1, and the top left is row 1,
col 1. The count in brackets is at the end of the clue itself.

**sudoku/**: a file a puzzle, named by its number in the issue. `rows` is nine rows of nine, and `_` is is an empty
cell. A sudoku we print has one solution.

**riddles.json**: the question, then the answer.

**wordsearch.json**: the words only. The grid is made when the page is laid out.
