# Saturday 28 November: engineer's notes

Callum Ferreira, 30 November.

## What happened

The studio circuit's breaker tripped at 14:07 (the green room kettle is on the same circuit and the element is
going). The desk, the mic amps and the encoder's audio interface all run from the UPS under the desk, and the UPS
did not hold: its battery failed its self-test in September and we had not replaced it. The encoder PC is in the rack
room on another circuit, so it stayed connected to Airloch and sent silence to `/live` until 14:50. Listeners heard
43 minutes of dead air.

## Why nothing caught it

- **The fallback mount was off.** Airloch should have moved listeners to `/fallback` (the auto DJ's overnight
  rotation) after 15 seconds of silence. It did not, because `/fallback` has been disabled since 17 October: for the
  encoder test that morning Rosalind switched it off at my request, so the test tone would not trip it, and we never
  switched it back on. `airloch mounts list` still shows it disabled. Mounts can only be changed by the station's
  Owner in Airloch, and Rosalind is our only Owner; the encoder's key in this repo is a Presenter key.
- **The monitor only watches for the source dropping.** The source never dropped, so the offline alarm never fired.
  The monitor can also alarm on silence (`silenceAlarm`, see `docs/monitor.md`), but we never set it.
- **The test had no step to put things back.** The runbook's "Encoder tests" section says nothing about restoring
  mounts afterwards.

## Action items

| # | What | Who | Status |
|---|---|---|---|
| 1 | Replace the UPS battery | Callum | Done: UPS battery replaced on 30 November, self-test passes |
| 2 | Kettle off the studio circuit | Callum | Done: moved to the kitchen on 29 November |
| 3 | Turn the fallback mount back on in Airloch | Owner | Open |
| 4 | Add a silence alarm: below -50 dB for 30 s, to the studio chat and the engineer's phone | | Open |
| 5 | Runbook: after any encoder test, check `airloch mounts list` and put the mounts back | | Open |
| 6 | Write it up for the December newsletter | | Open |
