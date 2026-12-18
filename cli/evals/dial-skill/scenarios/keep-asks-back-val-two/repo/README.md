# yellowhamble-status

The status page of Yellowhamble, the notes app (https://status.yellowhamble.io).

```sh
npm test
npm run build    # writes build/status.html
```

- `data/components.json`: the parts of the service and last month's uptime, written by our probes.
- `src/page.js`: the page.
- Crash reports from the apps go to Thrumbleby: [docs/thrumbleby.md](docs/thrumbleby.md).
