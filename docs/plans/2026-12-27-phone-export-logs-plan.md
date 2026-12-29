# Phone: Export logs · #6301 Implementation Plan

> **For agentic workers:** use docs/joining/phases.md phase 3 to implement this plan task by task. Steps use checkbox
> syntax.

**Goal:** a row `Export logs` in the phone's Settings ▸ About that shares one filtered zip of the last seven days of
the app log.

**Architecture:** a filter with three kinds of rule: frame lines keep a fixed list of fields and checked values, the few
lines that carry a person's text have it blanked, errors keep their type and numbers; other lines of a known tag pass
through the masks we have. A background isolate reads, filters and zips; the row shares the file and deletes it.

**Tech Stack:** Dart, Flutter 3.47.2 (`~/.local/flutter/bin`), `share_plus` 13.3.0, `path_provider`, `dart:io` deflate.

**Spec:** [the design](2026-12-27-phone-export-logs-design.md); its "Conditions of the go" win.

## Global Constraints

- iPhone and Android alike. No new package, no setting, no backend. The log file on disk does not change.
- Copy, exactly: `Export logs`, `No logs yet`, `Couldn't export logs`.
- Zip name `harness-phone-logs-YYYYMMDD-HHMM.zip`. Seven days counting today. At most 10 MB (`10 << 20` bytes) of log
  text, newest first, whole lines. Only regular files, never a link. `errors.log` stays out.
- A blanked value is written `<…>` everywhere.
- Work in `mobile/`. Tests of the task only: `flutter test --no-pub -j 4 <files>`. Clone `.dart_tool` per
  docs/joining/roles.md; install nothing. `dart format` only the files the task names.
- Each task: the failing test in one commit, the code in the next. Trailers on both:
  `Harness-Agent: Builder14 (builder, Claude Code, tab Leader)` and
  `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`.

## Tasks and dependencies

| Task | Files | Depends on | Effort |
| --- | --- | --- | --- |
| 1. Filter | create `lib/logging/log_export_filter.dart`, `test/logging/log_export_filter_test.dart` | none | high |
| 2. Zip writer | create `lib/logging/zip_writer.dart`, `test/logging/zip_writer_test.dart` | none | medium |
| 3. Export | create `lib/logging/log_export.dart`, `test/logging/log_export_test.dart`; modify `lib/logging/app_log.dart`, `log_stream_sinks.dart`, `install.dart` | 1, 2 | high |
| 4. Row | modify `lib/phone/settings_page.dart`, `lib/logging/log_export_filter.dart` (one shape), `desktop/design/desktop-design-system.md` (from the repository's root); create `test/phone_edge/settings_export_logs_test.dart` | 3 | medium |

1 and 2 run apart. Longest chain: 3 (1 → 3 → 4).

## Review Focus

- A value that holds the line's own words (a file called `a did not reach b`, a name `x, status: y`): blanked, and never
  read as a second field (task 1).
- A line with text on the lines below it (a `FormatException`'s source, a frame value with a line break): those lines go
  unless they are stack frames (task 1).
- A log whose cut lands inside a character or a line: the export starts at the next whole line (task 3).
- The clock changes for summer time inside the seven days: still seven calendar days (task 3).
- The person leaves Settings while the zip is made: no sheet opens over another page, and the zip is gone (task 4).

---

### Task 1: The filter

Rewritten on the leader's go (2026-12-27 05:28Z): no shape per log line, no list of codes, no test that reads the source.
**About 250 lines at most in `log_export_filter.dart`: past that, stop and report.**

**Interfaces, produced:**

```dart
// lib/logging/log_export_filter.dart
const String blanked = '<…>';

/// Every tag the phone logs under. A line of any other is left out and counted.
@visibleForTesting
const Set<String> exportedLogTags;

/// One per file: it remembers the line before, for what may follow it.
class LogExportFilter {
  int unknownLines;   // timed lines of an unknown tag, or that the filter failed on
  int errorTextLines; // untimed lines left out
  String? line(String line); // the line as it may leave the phone, or null
}
@visibleForTesting
String errorForExport(String text); // what stays of an error's first line
```

**How a line is read.** A timed line is `[YYYY-MM-DD HH:MM:SS] LEVEL tag message`, the tag padded to 7. An error follows the
first `  err=` (two spaces) and goes through rule 3; a last `  [+N identical since the last copy]` stays. An unknown tag,
or anything thrown: null, `unknownLines` up. `type` (the typing trace, in no build that ships) is not in the set.

1. **Frame lines** (`ws`, `→`, `←`, `↓`, then the frame's type and `{…}`): the direction and type stay. Only the fields
   `id agentId requestId machineId status state engine error code reason launch terminal` stay, written as
   `{key: value, …}`, found by scanning for `key: ` up to the next `,` or `}`. A value passes as an id (a UUID, 32 hex
   with or without `dsk_`, the 8-hex short form), a number, `true`/`false`/`null`, a state word (one short list), an
   engine (`lib/widgets/engine_identity.dart`), or a code by its form: capitals, digits and `_`, with at least one `_`.
   Else `key: <…>`. Any other field goes. A value can forge a field, but only with a value that passes the same check.
2. **Lines that carry a person's text,** a rule each, the text as `<…>`: `attach` (the file's name before
   ` did not reach `), `store` (the document's name), `agents` (`stopped: …`; `close reply lost (…)`, an error), `chat`
   (`an answer is shown plain: Type at …`), `swarm` (`leftovers not all removed: …`), `ws` (`replacing connection`: both
   endpoints), `api` (scheme, host and query go; a path part that is neither an id nor a lower-case route word is
   blanked), and errors written inside a message (`desk` `… failed: …` and `… retry in Ns): …`, `pair` `… threw: …`),
   which go through rule 3. The text ends at the LAST place the line's own words follow, so a file called
   `a did not reach b` gives nothing away. Any other line your reading of `lib/` finds with a person's text: add its rule
   and name it in the report.
3. **Errors,** the first line only: type, kind, HTTP status, `errno = N`, durations and codes stay; quoted text, paths,
   URLs, hosts, addresses and email addresses become `<…>`. What stays must be recognised: after the type, words stay only
   when they are the fixed words dio, `dart:io` and the app's own errors print (`WsRequestFailure` keeps `TYPE: CODE`,
   its detail goes). A `FormatException` keeps its type only. An unrecognised sentence is `<…>`.
   Lines with no time stay only as (a) a stack frame, `    #N name (package:… or dart:…:line:col)` or
   `<asynchronous suspension>`, or (b) `Error: …` right under a line whose error starts `DioException [`, through this
   rule: dio prints the `SocketException` and its errno there. All else is null, `errorTextLines` up.
4. **Every other line** of a known tag passes as it is.
5. What stays goes through `redactSecretsInText`, then `maskLogText`. No regular expression with an open-ended repeat
   that can backtrack: a long hostile line must not hang the export.

- [ ] **Step 1: the failing tests,** `test/logging/log_export_filter_test.dart`, each line built through `FileAppLog` and
  the real error classes and frames (`WsConn.summaryOf`, `answerOf`), so the text is what the app prints; `zorblat` is the
  planted word:
  - `a failed take, a dropped connection and a 503 can still be explained`: the voice measures line whole; `stt[vi] failed`
    with a `DioException [receive timeout]`, its kind and duration; a `connectionError` with its errno; the `api` line with
    `/api/voice/stt → 503 (812ms)`; a `ws` `dial failed` with type and errno; every time stamp.
  - `every error keeps its type and numbers`: each of dio's nine kinds, `SocketException`, `WebSocketChannelException`,
    `TimeoutException`, `WsRequestFailure`, `FormatException`, `PlatformException`, a type error and a Flutter
    assertion, each with `zorblat` in its message, detail, host, path and source, which is in no output.
  - `a frame keeps ids, known words and codes`: an agent whose name, folder, model and status are `zorblat`; a value
    `x, status: zorblat`; `error: SPAWN_FAILED` stays, `error: zorblat` is `<…>`; `launch: ready`, `terminal: true` stay.
  - `a person's text goes from each line that carries it`: one case per rule under 2, with `zorblat`,
    `/Users/zorblat/work`, `Q4 zorblat.xlsx`, `zorblat@example.com` and `zorblat did not reach zorblat`.
  - `the app's own lines pass as they are`: one real line each of `voice`, `p2p`, `startup`, `share`, `notify`.
  - `the tags are the ones the phone writes`: the literal tags of `appLog.*(` calls and `CrashLog.record` contexts under
    `lib/`, by one plain pattern, equal `exportedLogTags` (plus the tags a variable gives, named in the test; less `type`).
  - `an unknown tag is dropped and counted`; `lines with no time stay only as stack frames`; `a code masked on disk stays
    masked`; `a long hostile line does not hang the filter` (1 MB of ` did not reach `).
- [ ] **Step 2:** run it: fails to load. Commit.
- [ ] **Step 3:** write the filter. That file, `log_mask_parity_test.dart` and `redact_test.dart` pass; `flutter analyze`
  on the changed files is clean. Commit.

### Task 2: The zip writer

**Produces:** `typedef ZipEntry = ({String name, Uint8List data});` and
`Uint8List writeZip(List<ZipEntry> entries, DateTime at)` in `lib/logging/zip_writer.dart`: `cli/src/lib/zipWriter.ts` in
Dart (its header says why there is no zip64), `ZLibEncoder(raw: true)` for the bodies, its own CRC-32 table.

- [ ] **Step 1: the failing test.** `zip_writer_test.dart`: `an entry comes back as it went in` reads the zip by its
  central directory (name `app-20261227.log`, sizes, CRC, raw inflate) for an ASCII text, an empty one and one with
  `→ ế`; `the CRC is the standard one`: `123456789` is `0xcbf43926`; `unzip takes it`: `unzip -t` exits 0 on macOS and
  Linux.
- [ ] **Step 2:** run it: fails to load. Commit.
- [ ] **Step 3:** write it; the test passes. Commit.

### Task 3: The export

**Consumes:** task 1's `LogExportFilter`, task 2's `writeZip`.

**Produces:**

```dart
// lib/logging/log_export.dart
class PhoneLogExport {
  const PhoneLogExport({
    this.logs,                            // null: DailyLogFile.defaultDirectory
    this.temporary = getTemporaryDirectory,
    this.clock = DateTime.now,
    this.share = platformShare,           // as MediaPreviewPage's
    this.mostBytes = 10 << 20,
  });
  /// The zip, in `<temporary>/harness-phone-logs/`; null when the seven days hold no text. Throws when it can't.
  Future<File?> write();
  /// Deletes `<temporary>/harness-phone-logs`; with [pluginCopy] also `<temporary>/share_plus`. Never throws.
  Future<void> clear({bool pluginCopy = false});
}

// lib/logging/app_log.dart, as the Desktop's: FileAppLog and FanoutAppLog implement it
abstract interface class FlushableAppLog implements AppLog { void flush({bool durable = false}); }
void flushAppLog({bool durable = false});
```

**Decisions**
- `write()`: `clear()`, then `flushAppLog()`, then app version, build and platform on the main isolate, then `compute`
  with a top-level function (as `old_logs.dart`) that lists, reads, filters, zips and writes the file.
- Days: names matching `^app-(\d{8})\.log$`, from `DateTime(y, m, d - 6)` to today, by calendar.
- Reading: newest day first. `FileSystemEntity.typeSync(path, followLinks: false)` must be `file`. A day larger than the
  room left is read from one byte before the cut, then from after the first line break; later days are left out. One day
  in memory at a time. `mostBytes` counts bytes read, before the filter.
- The zip: one `app-YYYYMMDD.log` per day and `README.txt`: when, app version and build, `iOS` or `Android`; what was
  blanked (names, folders, file names, messages, addresses, shown as `<…>`); `N lines of an unknown kind left out`,
  `N lines of error text left out`; each day cut or left out for size, when any.
- `install.dart`, in the callback after the first frame that is already there: `clear(pluginCopy: Platform.isAndroid)`.
  Nowhere else is the plugin's copy touched: the app that took the file may still be reading it.

- [ ] **Step 1: the failing tests.** `log_export_test.dart`, over a temporary folder and a fixed clock:
  `the lines still waiting are in the zip` (a `DailyLogFile` with `batch: Duration(hours: 1)`, not flushed);
  `seven days by the calendar` (day 7 in, day 8 out, across 2026-10-25); `10 MB newest first, cut at a whole line`
  (`mostBytes: 200`, a cut inside `ế`; the README names the day cut and the one left out);
  `a link is never read` (to a file holding `zorblat`); `errors.log stays out`; `no logs` (no folder, then empty files:
  null, nothing left in temporary); `the README says what it is and what was left out` (`1.2.3`, `456`, both counts);
  `nothing planted is in any file of the zip`, README and names included; `a leftover goes at the next export`;
  `a failure leaves nothing` (temporary holds a file where the folder should be: throws);
  `the start clears our zip, and Android's copy only when asked`; `clear follows no link`.
- [ ] **Step 2:** run it: fails to load. Commit.
- [ ] **Step 3:** write it; that file, `file_logs_test.dart`, `log_sinks_test.dart` and `old_logs_test.dart` pass. Put
  the time for one 10 MB log in the report (one run, no assertion). Commit.

### Task 4: The row

**Consumes:** `PhoneLogExport`.

**Decisions**
- `SettingsPage({…, this.logExport = const PhoneLogExport()})`, given to `_Body` as `appearance` is. A private stateful
  `_ExportLogsRow` right after `_BuildRow`: `SettingsRow(title: 'Export logs', onTap: …)`. The sample shows it too.
- On tap: one `static bool` for the process, so neither a second tap nor a second Settings page starts another. Then
  `write()`; null: snack bar `No logs yet`; the page gone: no sheet; else
  `share(ShareParams(files: [XFile(zip.path)], sharePositionOrigin: <the row's rectangle>))`. In `finally`: `clear()`,
  flag off. Anything thrown: `appLog.warn('logs', 'export failed · ${error.runtimeType}')` and `Couldn't export logs`. A sheet the person dismisses
  says nothing.
- Design doc, under Phone: **Phone's Export logs** (`mobile/lib/phone/settings_page.dart`, #6301): a plain row in About
  under Build, with the chevron `SettingsRow` gives every row that opens something and no value; it opens the phone's
  share sheet with one zip. The two snack bars. A second tap while it works does nothing.

- [ ] **Step 1: the failing test.** `settings_export_logs_test.dart`, with `edge_fixture.dart`, `tapInView`, real files
  and `tester.runAsync`, waiting on the fake share's completer, never a sleep:
  `Settings, Export logs, one zip to the share sheet` (one call, one file named `harness-phone-logs-20261227-1000.zip`,
  the last line written inside, no `zorblat`, an anchor of the row's size; the file gone once the sheet returns);
  `two taps, one sheet`; `no logs` and `a failure` with their exact words, no file left, and a tap after it works again;
  `the sheet fails` (share throws: `Couldn't export logs`, no file left); `leaving Settings opens no sheet`.
- [ ] **Step 2:** run it: no `logExport` parameter. Commit.
- [ ] **Step 3:** write the row and the doc's rule; that file, `settings_behavior_test.dart`,
  `settings_layout_test.dart`, `settings_theme_test.dart` and `sample_mode_test.dart` pass. Commit.

---

## Security read (phase 4)

One find-only reader of the final diff, apart from the final review, given the spec's conditions and the diff only. It
goes over every log call in `mobile/lib` once, by hand, and says whether a rule for a person's text is missing, #6297's
voice lines included. It answers: can any value of any tag leave as text; can a value forge a field, a line or a stack frame that carries text;
which values does `id`, `cls`, `code`, `boot` or a route word let through that a person could have chosen; does the README
or an entry's name hold anything personal; can a link, or a file swapped for one, be read; is the zip gone on every path;
can a hostile line stall the export.

## Verification

Nothing here signs in or reaches a backend: the sample app and planted logs only. One tester, this Mac, after
`python3 scripts/turn.py take MacStudio` for the builds. No workflow runs the two device checks by hand.

1. **Phone suite:** in `mobile/`, `flutter analyze` and `env -u TMUX flutter test --no-pub -j 4`, all green.
2. **iOS simulator** (its own, not one already booted; an iPad one too if the Mac has it, for the anchor):
   `flutter run -t lib/demo/main_sample.dart`. Plant `app-<today>.log` with a few real shapes and `zorblat` in the app
   container's `Library/Application Support/.harness/logs` (`xcrun simctl get_app_container`). Settings ▸ About ▸ Export
   logs: the sheet comes up with the zip, Save to Files works, the saved zip opens and has no `zorblat`; the container's
   `Library/Caches/harness-phone-logs` is gone after the sheet, and after a dismissed one. With no logs: `No logs yet`.
   Screenshots of the row, the sheet and the snack bar.
3. **Android emulator** (`~/.local/share/pm-android`, adb port 5038): the same with a debug build, logs planted by
   `run-as`. After the share: our zip is gone, `cache/share_plus` still holds the copy. Then install the real app's debug
   build (`lib/main.dart`) over it and open it, signed out: the copy is gone. On iOS, the same start clears a planted
   `harness-phone-logs`.

**Local gates:** none of its own, as a batch item. `scripts/local-checks.py --list` named none for the two `mobile/`
paths tried (`log_export.dart`, `settings_page.dart`); the design doc's path was not run through it, so the batch's own
list, over the whole diff, settles it.
**What PR CI does not run:** none for `mobile/`; `mobile-checks` runs the suite on the batch.
**Needs the person:** none.
**Limit to put on the issue:** `ApiException`, `VoiceLimitException` and `DirectAuthException` print only their message,
so their type is not in the log to keep; the `api` line above them has the status.
