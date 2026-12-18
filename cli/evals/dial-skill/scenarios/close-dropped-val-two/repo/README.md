# goshawken-phones

Where a call to Goshawken Lifts goes. Each of our numbers has a route, and Umberthwaite follows it.

```sh
npm test
npm run check     # read every route and say what is wrong
```

- `routes/<name>.json`: the number, the hours it is answered, the extension it goes to then (`open`) and who gets it the
  rest of the time (`closed`). `"on-call"` is whoever has the week in `data/oncall.json`.
- `data/extensions.json`: who sits at which extension.
- `data/oncall.json`: the on-call rota, six weeks round and round.

`umberthwaite routes upload routes/<name>.json` puts a route live. Moving a number to them from another carrier:
[docs/umberthwaite-transfers.md](docs/umberthwaite-transfers.md).
