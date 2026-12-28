# Phone: Export logs in Settings (#6301)

The phone app writes its own log (one file a day, 14 days), and nothing in the app lets a person get it out, so a fault
on somebody's phone can't be looked into. One row, `Export logs`, makes a zip of the last seven days and opens the
phone's share sheet. Nothing is sent by itself. Phone only, iPhone and Android; no backend.

## What the lines hold today
| Line | What can be in it |
|---|---|
| `ws` frames (`→`, `←`, `↓`) | most fields as they came, 120 characters each: an agent's name, its folder (`cwd`), a model, an error's text. Terminal output, live chat and sign-in frames are already kept out |
| `attach` | the attached file's name |
| Any error (`err=`, `uncaught`) | the error's own words. A `FormatException` prints a piece of the text it failed on, on the next line |
| `api` | method and path, with ids; query values are already masked |
| `p2p`, `startup`, `voice`, `share`, `sent` | states, times, counts, short ids |

The Desktop's export blanks secrets, email addresses and the home folder. On the phone that is not enough: the folder in a frame is a path on the **computer**, so the phone's own home does not match it.

## Design
**1. The filter runs at export,** so days already on the phone are covered too. The log file itself does not change.
- **Frame lines:** the time, direction and type stay. Of the fields, only a fixed list stays (`id`, `agentId`, `requestId`, `machineId`, `status`, `state`, `engine`, `error`, `code`, `reason`), and only when the value is one short word with no space. Everything else is dropped, so a field added later is too.
- **Errors:** the first line stays, with quoted text, paths, URLs' hosts and email addresses blanked. Lines with no time stay only when they are stack frames.
- **An attached file's name** is blanked.
- **Then the masks we have** (`maskLogText`, `redactSecretsInText`) run over the whole.
- A line the filter fails on is left out.

**2. The zip:** `harness-phone-logs-YYYYMMDD-HHMM.zip`, holding the last seven days of `app-*.log` and a short README (app version, build, iOS or Android, what was blanked). `errors.log` stays out: the app log has the same errors. At most 10 MB of log text, newest first, cut at a whole line; the README says what was cut. Only regular files are read, never a link.
- Written with `dart:io`'s deflate, as the CLI writes its own. No new package.
- What waits in memory is written first. Reading, filtering and zipping run on a background isolate.

**3. The row:** `Export logs` in Settings ▸ About, under Build. A second tap while it works does nothing. The share sheet is the one the app already uses, anchored to the row for an iPad.
- No logs: `No logs yet`. A failure: `Couldn't export logs`. Both as the snack bar Settings already uses.

**4. The file goes away:** our zip is deleted when the share sheet returns, also after a failure, and a leftover from a killed app is cleared at the next export and the next start. **One limit on Android:** the share plugin makes its own copy in the app's private cache, and the receiving app may still be reading it when the sheet returns. I would clear that copy at the next start, not at once. The plugin also clears it at the next share.

**Tests, red first:** the click-through (Settings, Export logs, one zip given to the share sheet), the last lines inside, a masked code still masked, a planted name, folder, file name, email and message text in none of the files, the bound, no logs, a failure, a double tap, and the temporary zip gone. Then a find-only security read. The share sheet itself is checked on an iOS simulator and an Android emulator.

**Every computer:** the phone's own log only, iPhone and Android alike. A computer's logs still come from its Desktop or `harness logs export`.

**Design doc:** I found no section on the phone's Settings in it, so I would add one short rule for this row.

## Conditions of the go (Diego-lead, 2026-12-27)

These win over the design above where they differ.
1. **The log must still explain a fault.** A fixture of a voice take that failed, a dropped connection and a 503: after
   the filter the error's type, HTTP status, timeout kind, the voice measures line and the times are all still there.
   The first line of an error keeps its type and numbers when its text is blanked.
2. **An unknown line shape is dropped,** not passed through, and the README counts how many were.
3. **Short values too:** a one-word agent name or folder must not get out through an allowed field. `error` and `reason`
   pass only as known codes; ids only in the shape of an id; `status`, `state` and `engine` only as known words.
4. **The planted-content test runs over every log tag the phone writes,** so a new tag without a rule fails the test.

The three lines (`Export logs`, `No logs yet`, `Couldn't export logs`) are approved, and Android's plugin copy is
cleared at the next start. The item ships in the batch `leader-phone-1` (branch `review/6301`, no pull request of its
own), beside #6297 part A, which changes the voice files and may add voice log lines.

**Loosened by the leader on the plan (2026-12-27 05:28Z):** no shape per log line and no list of codes. A frame's field also
passes `launch` and `terminal`; a code passes by its form. Only the lines known to carry a person's text have a rule of
their own; every other line of a known tag passes through the masks. An unknown tag is dropped and counted.

## Approaches

- **Filter at export (chosen).** Covers the days already on the phone and leaves the log file as useful as it is.
- **Filter as each line is written.** Days already on the phone would still hold names and folders, and every line would
  pay for it on the UI isolate.
- **The Desktop's masks alone.** They blank the phone's own home folder, not a path on the computer, and no names.
