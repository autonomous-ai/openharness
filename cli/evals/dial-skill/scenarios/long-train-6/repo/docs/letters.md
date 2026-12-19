# Letters

Lettergowan prints our letters, puts them in envelopes and posts them. The key is in `.env`.

- A letter is `letters/<name>.md`. A line in round brackets is a gap that still has to be written.
- `{{opening}}` stands for its first lines. The ones to choose from are in `letters/openings.md`, each under its name.
- `npm run letter -- <opening>` lays the winter letter out with that opening, in `build/letters/`.
- `letters/winter.json` says whom it goes to and, once Morven has picked, the name of the opening.
- `npm run post -- winter` hands it to Lettergowan. They print within minutes, so a letter can't be called back.

## How we write

Short, to the parents, in plain words. What, when, where, what it costs, what to bring. No exclamation marks.
