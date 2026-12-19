# Cluehollin

A weekly magazine of puzzles, on paper and at https://www.cluehollin.com. Dorrit Penhallow and Basil Thorne edit it
between them. This holds the issue we are working on, the site's pages and the tools we check both with.

```
npm test
npm run build                 # build/: the pages, and this issue's contents, puzzles and solutions
npm run proof                 # doubled words and double spaces, everywhere or in one folder
npm run solve                 # how many solutions each sudoku has, or the one named
copyhollock sync issue-64     # takes our changes into the issue's draft
```

- `issues/64/`: the issue. What is in its files: [docs/files.md](docs/files.md).
- `pages/`: the site's pages. How we write: [docs/style.md](docs/style.md).
- `docs/setters.md`: what we ask of the people who set the puzzles.
- `data/archive.json`, `collections/`: the old issues, and how they open: [docs/archive.md](docs/archive.md).
