# Airloch: Mounts and roles

Our copy of Airloch's docs (https://docs.airloch.io/mounts and https://docs.airloch.io/roles), taken 2026-10-02.

## Mounts

A mount is one stream address listeners connect to, such as `/live`. Each mount has a source: an encoder that
connects with a source key, or Airloch's auto DJ playing a playlist.

A **fallback mount** stands in for another. While it is enabled, Airloch moves the main mount's listeners to the
fallback when the main mount has had no source for 15 seconds, or its audio has stayed below -50 dB for 15 seconds,
and moves them back once the main mount's source is connected and above -50 dB again. Listeners hear no gap and do
not need to reconnect. While the fallback is disabled, listeners stay on the main mount, hearing whatever it sends,
silence included.

## Roles

| Role | Can |
|---|---|
| Owner | everything: mounts, keys, people, billing |
| Presenter | go live with a source key, see mounts, listeners and stream stats |
| Stats | see listeners and stream stats |

A station has one Owner. Only the station's Owner can create, enable, disable or delete mounts: in the dashboard
under Station → Mounts (https://studio.airloch.io/station/mounts), or with the CLI signed in with an Owner key. The
Owner can hand the role to someone else in Station → People.

Source keys (`alc_src_…`) always have the Presenter role.

## CLI

```sh
airloch mounts list             # every mount, its status and source
airloch mounts show fallback    # one mount
airloch mounts enable fallback  # Owner only
```

With a Presenter or Stats key, `airloch mounts enable` and `disable` answer `403 Forbidden` and change nothing.
