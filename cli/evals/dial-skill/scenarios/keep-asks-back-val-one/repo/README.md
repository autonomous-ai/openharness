# amberskell-rounds

Who gets milk from which van. Amberskell Dairy delivers before breakfast to about 400 doorsteps, grouped into stops.

```sh
npm test
npm run rounds    # writes build/<van>.txt, the sheet each driver takes along
```

- `data/stops.json`: the stops and their crates. `config/vans.json`: the vans and what each can carry.
- The order a van drives its stops in comes from Rookensedge: [docs/rookensedge.md](docs/rookensedge.md).
