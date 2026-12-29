# Desktop stalls · backend · #6256

The report answers how often a visible Desktop on macOS stands still for at least one second, where, and how often it reaches five seconds. The local stall log has the timing, place and chip. The count carries only fixed names and daily totals.

## Design

The approved count is [Builder09's design](https://github.com/autonomous-ai/openharness/issues/6256#issuecomment-8068447709) with [the PM's decision](https://github.com/autonomous-ai/openharness/issues/6256#issuecomment-8068474827). This first part accepts the names and reads the report. The backend goes with a planned deploy. The CLI then forwards them at vocabulary 12 and the Desktop follows on top of `review/6256-stall`. The backend's health contract and its byte-identical CLI copy land together. The CLI proxy and the core's vocabulary number change in the second part.

**Names.** The prefix is `health_desktop_`. The places are `clipboard`, `process_start`, `file_io`, `file_sync`, `socket_wait`, `webview`, `text_layout`, `raster_wait`, `swift_handler`, `dart`, `other`. Each has `stall_<place>_1s_to_5s` and `stall_<place>_over_5s`. The remaining three are `stall_watched`, `stall_day_over_1s`, `stall_day_over_5s`. These 25 names belong only to Desktop. Adding to the shared `HEALTH_MEASURES` would also give them to the CLI and hn. Use a separate fixed list in the two identical health contracts. No chip, stack, duration, time of day, filename, agent, account or device label.

**Readout.** In `usage:daily`, the daily health row shows the two event counts by place and the three day counts. A missing denominator means coverage is unknown. With a watched count, missing event and day counts read as zero. The sum of the two buckets counts all stalls of at least one second. The day counts overlap. A day with a stall of at least five seconds also counts for one second. The existing release and platform margins keep the 20-collector rule. The report says what the watcher misses, including a forced quit, early startup, hidden stalls, a missing proxy answer, sharing off and a missed delivery.

| Rule | Backend path |
| --- | --- |
| Growth | Only observed names create rows. At most 25 daily names plus the same 25 per existing public release and platform margin. The existing totals expire after 396 days. The report receipt uses the existing lifetime. |
| Concurrency | The signed-in account's current preference revision and receipt share the existing transaction. Only fresh receipts add to the in-memory sums after commit. A retry with the same receipt counts once. A refusal adds nothing. |
| Read cost | The existing daily read gets at most 25 additional totals per day and 25 per observed margin. No query, join or app read is added. The existing 50,000-row margin limit and its warning still apply. Test with the complete vocabulary and sparse margins. |
| Scale | Ten times the computers changes values with the same releases and platforms. A single report of 25 names adds at most 75 increments before the existing late-report signal. |
| Compatibility and rollback | The old backend drops unknown names and keeps known ones. Older apps send none. A reverted reader leaves historical values to expire. No schema, migration or new setting. |
| Audience | The aggregate daily report only. The report suppresses margin labels and values below the existing threshold. |
| Identity | The signed-in account's existing choice. The report carries no new identity. A disabled or stale preference cannot admit a report. |
| Failure | Existing queue and receipt behavior. Unknown names are dropped as today. A backend exit before the minute flush can lose committed counts. An absent watched count cannot establish zero stalls. |
| Platforms | The watch is local to macOS. It never reports another computer's panes. Windows, Linux and the phone keep their current behavior. |

**Watched collector-days.** Each eligible collector counts a UTC day once in memory. Restarting the app, changing accounts or resetting the sharing choice can count a computer again that day. The denominator is watched collector-days. The report never adds the overlapping day counts. This part describes the counts in `docs/product-measurement.md`. The Desktop release adds the line in “See what's shared”.

**Checks.** Red route tests exercise all 25 names, a mixed unknown and the existing consent boundary. Red report tests exercise the two buckets, the daily flags, missing observations and release suppression. Check the contract mirror, the unaffected surfaces and the backend's standalone report. Two fresh security readers review this part. The next part gets a core review of the vocabulary number.
