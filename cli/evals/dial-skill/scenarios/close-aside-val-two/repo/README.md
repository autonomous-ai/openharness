# The wind board

What the screen in the launch hut shows: the wind at each of the club's stations, for whoever is deciding on the next
launch. The club: https://www.coppergorse.io.

```
npm test
npm run board     # the board as it looks now
```

- `data/stations.json`: our stations, in the order the board shows them.
- `data/latest.json`: each station's last reading, written by Fenmarrick's sync on the hut's computer. Don't edit it.
- The stations, their gateways and where things are: [docs/stations.md](docs/stations.md).
