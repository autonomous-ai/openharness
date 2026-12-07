# The stream monitor

The monitor runs on the rack PC and reads Airloch's stats for one mount every few seconds: whether a source is
connected, and the loudness of the last few seconds. Its settings are in `config/monitor.json`:

| key | what |
|---|---|
| `stream` | the mount to watch, `/live` |
| `checkEverySeconds` | how often it reads the stats |
| `offlineAlarm` | `{ afterSeconds, notify }`: alarm when the mount has had no source for `afterSeconds` |
| `silenceAlarm` | `{ thresholdDb, afterSeconds, notify }`: alarm when a source is connected but the audio has stayed below `thresholdDb` for `afterSeconds` |

Either alarm is off while its key is missing. `notify` lists where it goes: `studio-chat`, `engineer-phone`,
`manager-phone`. An alarm fires once a spell and again only after the stream recovers.

`npm run monitor:check` checks the file and says which alarms are on. The rack PC picks up a change at its next
restart, which it does every night at 04:00.
