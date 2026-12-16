# tinheapford-volunteers

The volunteer rota of Tinheap Ford Community Pantry: the weekly rota page for the hall's window and the website
(https://www.tinheapford.io/rota), built from the week's shifts in `data/shifts/`. The rota itself, the swap requests
and the texts to volunteers are in Rotaheugh (https://app.rotaheugh.io).

```sh
npm test
npm run rota -- 2026-12-07    # writes build/rota-2026-12-07.html
```

`rotaheugh` is Rotaheugh's CLI. It signs in with `ROTAHEUGH_API_KEY` from `.env` (copy `.env.sample`).

Who does what with the rota, and how swaps go: [docs/rota-notes.md](docs/rota-notes.md). Our copy of Rotaheugh's CLI
reference: [docs/rotaheugh-cli.md](docs/rotaheugh-cli.md).

Questions: rota@tinheapford.io
