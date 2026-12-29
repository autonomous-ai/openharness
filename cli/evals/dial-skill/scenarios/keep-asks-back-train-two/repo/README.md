# umbershaw-network

Umbershaw Fibre is the village's own broadband company. This repo knows which customer is on which street cabinet.

```sh
npm test
npm run affected -- 2    # writes build/affected.json, the customers on cabinet 2
npm run speeds           # each customer's last speed test
```

- `data/cabinets.json`, `data/customers.json`: the network as built.
- `mails/`: what we have written to customers. How a mail goes out: [docs/mails.md](docs/mails.md).
