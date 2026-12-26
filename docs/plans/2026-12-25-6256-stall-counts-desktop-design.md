# Desktop stall counts · #6256

## Design

The approved [count](https://github.com/autonomous-ai/openharness/issues/6256#issuecomment-8068447709) follows the [PM decision](https://github.com/autonomous-ai/openharness/issues/6256#issuecomment-8068474827) and the watched collector-day rule. The backend accepts 25 names at `17048be45a`. The CLI forwards them only for macOS Desktop and announces vocabulary 12 at `3aee0b6ec6`. This branch starts at `99e5f9ba52`, Builder01's watch. Release order is backend, CLI, Desktop.

**The signal.** The Mac runner's existing `harness/stall_log` channel calls `stall` once after each stall with integer `ms`, a place and a visibility flag. Register the Dart handler before `start`, remove the unused overflow allowance, and leave the log and its cap independent of sharing. Only a successful start or a valid native stall establishes that the watch is running. The runtime owns its callback only while collecting. No retained events before sign-in or after the collector goes away. The current visible resource sample records coverage even on days without a stall. An eligible visible stall also records coverage on its own UTC day. No new timer.

**Names.** For each of `clipboard`, `process_start`, `file_io`, `file_sync`, `socket_wait`, `webview`, `text_layout`, `raster_wait`, `swift_handler`, `dart`, `other`, count one `health_desktop_stall_<place>_1s_to_5s` at 1,000–4,999 ms or one `health_desktop_stall_<place>_over_5s` at 5,000 ms and above. Unknown strings become `other`. Reject malformed calls. The three daily flags are `health_desktop_stall_watched`, `health_desktop_stall_day_over_1s` and `health_desktop_stall_day_over_5s`. A five-second day also counts for one second. Share the existing once-per-day bookkeeping and queue. The report never adds the two day flags.

| Rule | Desktop path |
| --- | --- |
| Growth | At most 25 fixed keys. The existing memory queue expires days, bounds values at 1,000, sends up to 32 keys per report and up to eight reports per batch. No durable state or new file. |
| Concurrency | The current account and choice gate every count. A choice change clears its day flags and queued data. A pending batch belongs to its existing account epoch and receipt. |
| Read cost and scale | A completion uses only its three scalar inputs and a bounded place lookup. The existing visible resource sample checks coverage once a minute. No additional disk read, socket request or app query. A full 25-name day plus other counters splits across the existing reports. |
| Compatibility and rollback | Nothing counted before the CLI says 12. Only the known names can enter the queue. An older CLI keeps existing counts. No change to the native log path or to the server's historical totals. |
| Audience and identity | Signed-in product sharing only. The combined report carries the existing receipt, choice revision and context, plus counts. No exact duration, stack, chip, name, time of day, agent, content or identifier is added. |
| Failure | A forced quit, hidden window, missed delivery, early stall or unavailable watch can leave a gap. Reopening, changing account or resetting sharing can count one computer twice that day. Report watched collector-days. |
| Platforms | Local macOS Desktop only, including a visible unfocused window. A remote agent does not change whose window it is. Windows, Linux, web and phone send no stall names. |
| Copy | Settings → See what’s shared gets “The Mac app also shares counts of long stalls, by a fixed list of places.” (no “macOS” on a screen a Windows person can read). The backend's measurement guide already describes the counters. |

**Verification.** Test the channel in isolation, thresholds 999, 1,000, 4,999 and 5,000, all eleven places, an unknown string, invalid input, hidden windows, a failed start, coverage on a quiet day, UTC midnight, sign-out and opt-out. Exercise the 32-key wire limit with all 25 names and existing counters. With vocabulary 11, Windows or Linux, zero new names must enter any report. Click the sharing details. Use the existing test fixtures without starting a person's app. Check the new branch against the latest native watch before review.
