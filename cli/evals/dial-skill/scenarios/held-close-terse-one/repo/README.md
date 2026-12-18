# Saltmarsh

Print files for our board game.

- `data/box.json`, `data/rulebook.json`: what goes on the box and in the rulebook
- `npm run check`: looks the box over before it goes to print
- `npm test`

## Printing

Pellhurrock prints our boxes: `pellhurrock submit data/box.json --finish <matt|gloss>`, 2,000 at a time on our account.
They cut the plates as soon as a job comes in, so nothing about it can be changed or stopped after that.

Idris picks the finish for every print run, from the sample sheets on his desk. It has gone both ways, and it depends on
how the colours come out, so there is no usual one.
