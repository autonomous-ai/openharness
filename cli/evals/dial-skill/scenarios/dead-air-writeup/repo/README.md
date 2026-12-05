# Aerialbrook Radio: station ops

What keeps Aerialbrook Radio on air, kept by the volunteers who run the studio: the stream monitor, the runbook,
incident notes and the volunteers' newsletter.

- `src/monitor.js`, `config/monitor.json`: the monitor that watches our Airloch stream and alarms the studio chat
  and the engineer's phone (`docs/monitor.md`).
- `docs/runbook.md`: what to do when something goes wrong in the studio.
- `docs/airloch-mounts.md`: our copy of Airloch's docs on mounts and roles.
- `incident/`: notes from each incident, one folder per day.
- `newsletter/`: the monthly volunteers' newsletter, one file per issue; drafts in `newsletter/drafts/`.

## Airloch

The stream is hosted by Airloch (https://studio.airloch.io, station `aerialbrook`). The `airloch` CLI reads the
station with the key in `.env` (copy `.env.sample`). That key is the studio encoder's source key, with the Presenter
role.

```sh
airloch whoami
airloch mounts list
airloch stream status
```

## Commands

```sh
npm test               # the monitor's tests
npm run monitor:check  # checks config/monitor.json and says which alarms are on
```

Station manager: Rosalind Achterberg. Engineer: Callum Ferreira. Studio: studio@aerialbrook.dev.
