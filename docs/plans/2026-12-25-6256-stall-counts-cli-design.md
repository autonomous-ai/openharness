# Desktop stalls · CLI · #6256

## Design

The [approved design](https://github.com/autonomous-ai/openharness/issues/6256#issuecomment-8068447709) and [PM decision](https://github.com/autonomous-ai/openharness/issues/6256#issuecomment-8068474827) cover the three parts. This part starts at the backend head `17048be45a`. The backend accepts the fixed names first. The CLI forwards them second and announces vocabulary 12. The Desktop follows on top of the stall log. Only the local Mac's Desktop watches its window. The report names watched collector-days and its restart limit. No chip or exact timing is sent.

**One boundary.** Use the existing app report proxy. Admit the 25 fixed `health_desktop_stall_` keys from the shared vocabulary only for a Desktop report with macOS context. Normal reports, legacy UI-only requests and CLI and hn measures keep their existing rules. The core's existing route announces 12 through its current header. That single value is the whole core change.

| Rule | Path |
| --- | --- |
| Growth | No new file or queue. The existing signed-in queue holds the report. Only observed names reach the existing daily totals, which expire after 396 days. |
| Concurrency | The existing account choice and receipt are checked together. The backend counts fresh receipts once after commit. |
| Read cost | The gateway validates one report up to 8 KiB and 32 input keys, each an integer from 1 to 1,000. It adds no read. |
| Scale | No extra request, timer or route. The fixed names can occupy at most 25 slots in a report. |
| Compatibility and rollback | The old CLI announces a lower vocabulary. Desktop waits for 12 before counting. A backend too old for a name drops it under its existing rule. A new CLI accepts older reports. |
| Audience and identity | No labels or fields beyond the existing fixed names, account choice, reporting context and receipt. No added content, device ID or chip. |
| Failure | Mixed unknown names are dropped with the existing one-per-report signal. Unknown-only reports and known forbidden names are refused. The existing retry and loss rules apply. |
| Platforms | The gateway for this computer forwards its own Desktop's report. A Windows, Linux, phone or legacy report cannot submit a stall key. |
