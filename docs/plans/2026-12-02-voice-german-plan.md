# German as a voice language: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use devcrew phase 3 to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** German (`de`, shown as "Deutsch") is offered wherever the other six voice languages are, and what is said in it is transcribed as German.

**Architecture:** Each component keeps its own copy of the language list; German is one more entry, last, after Italiano, in each. The backend's two lists (`VOICE_LANGS`, `VOICE_WAV_LANGS`) gate every voice path, so they decide what is transcribed; the apps only offer and send the code. No model, protocol, firmware or daemon change.

**Tech Stack:** TypeScript (backend: Fastify, vitest; CLI: vitest), Flutter (desktop, mobile), Rust (device-app on Tauri 2, TUI).

**Spec:** [docs/plans/2026-12-02-voice-german-design.md](2026-12-02-voice-german-design.md)

## Base

- Branch `feat/voice-german`, head `69a29e074a`. The spec and this plan are the first commit.
- Nothing is installed in this worktree: each task's first step installs only its own component's dependencies.
- Tasks name code by name, not by line. If a name below is gone, stop and report.
- Every cargo command for device-app runs with `CARGO_TARGET_DIR=~/.cache/harness-device-target` (device-app/AGENTS.md: Tauri compiles once).

## Global Constraints

- Code `de`, label `Deutsch`, always the last entry, after `it` / `Italiano`. The order everywhere: `en` English, `vi` Tiếng Việt, `es` Español, `fr` Français, `ja` 日本語, `it` Italiano, `de` Deutsch.
- Deepgram model stays `nova-3` for `de` in both `backend/src/lib/deepgram.ts` and `backend/src/lib/deepgramWav.ts`. No live Deepgram call anywhere.
- Not changed: `cli/src/cable/cableHost.ts` `voiceLang()`; `backend/src/routes/cursor.ts`, `backend/src/routes/voice.ts`, `backend/src/lib/deviceWs.ts` (code; they gate on the two backend lists); firmware; docs.
- A test that used `de` as "a code outside the list" now uses `pt` (Portuguese, offered nowhere), so it still tests the same thing.
- Comments that count the languages ("six", "Six") in files a task touches say seven.
- No file under `cli/src/core/`, `cli/src/services/`, `cli/src/harnessd/` or `cli/src/cable/` changes.
- Commit nothing outside the task's own files. One red commit (the failing test), then one code commit, per task.

## Review Focus

1. **The backend's twin lists drift.** `VOICE_LANGS` (device PCM path) and `VOICE_WAV_LANGS` (dial and phone WAV path) are copies; one getting `de` without the other transcribes German as English on one path only. Pinned by Task 1's twin test (same codes, same order).
2. **A test that used `de` as an unknown code flips meaning.** Eight tests use `de` as "not a language" (CLI `client.spec.ts` two, device-app `types.rs` two and `main.rs` one, mobile `voice_language_store_test.dart` two, TUI `hardware.rs` one). Each moves to `pt` in its task, so the "outside the list" case stays tested.
3. **A dial already holding `de`** (set from another app) is shown by name: Desktop's read-only label says Deutsch (Task 3 test), the TUI marks `language:de` Current (Task 6 test), the device app checks Deutsch (its existing per-`ALL` model and app tests, which now include `De`).
4. **A new app's `de` meets an old backend or CLI.** An old backend transcribes it as English; an old CLI's `hardware watch` drops the Harness Device's `{"voiceLang":"de"}` line. No test can hold two versions; the [Release](#release) order does: backend first, CLI before the device app.
5. **A German phone that never picked a language** now defaults to German, and one that saved a choice keeps it. Pinned by Task 5's `de_DE` default test; the saved-choice case is the existing "a chosen language is remembered" test.

---

### Task 1: Backend knows `de`

**Effort:** high (two lib lists plus a new route test harness for `/api/cursor/stt`, which has no test today).
**Depends on:** none.
**Platforms:** the backend runs on Linux (its Docker image); it serves every client on every platform.

**Files:**
- Modify: `backend/src/lib/deepgram.ts` (`VOICE_LANGS`; the comment above it)
- Modify: `backend/src/lib/deepgramWav.ts` (`VOICE_WAV_LANGS`; "Six short strings" in its comment)
- Create: `backend/src/lib/deepgramLangs.test.ts`
- Modify: `backend/src/routes/voice.test.ts`
- Create: `backend/src/routes/cursor.test.ts`

**Interfaces:**
- Consumes: `normalizeLang(lang: unknown): VoiceLang`, `transcribe(pcm, sampleRate, lang)` from `deepgram.ts`; `VOICE_WAV_LANGS: Set<string>`, `transcribeWavWithDeepgram(audio, contentType, lang)` from `deepgramWav.ts`; `voiceRoutes`, `VOICE_STT_PATH` from `routes/voice.ts`; `cursorRoutes`, `CURSOR_STT_PATH` from `routes/cursor.ts`.
- Produces: `VOICE_LANGS = ['en', 'vi', 'es', 'fr', 'ja', 'it', 'de'] as const` and `VOICE_WAV_LANGS = new Set(['en', 'vi', 'es', 'fr', 'ja', 'it', 'de'])`.

- [ ] **Step 1: Install.** `cd backend && npm ci`.

- [ ] **Step 2: Write the failing tests.**

`backend/src/lib/deepgramLangs.test.ts`, with the same `env` mock (`DEEPGRAM_API_KEY: 'dg-key'`), `fetch` stub and `query` helper as `deepgramOptOut.test.ts`:
```ts
it('normalizeLang keeps de', () => expect(normalizeLang('de')).toBe('de'))
it('the device PCM path sends German to nova-3', async () => {
  await transcribe(Buffer.from('pcm'), 16000, 'de')
  expect(query(urls[0])).toMatchObject({ model: 'nova-3', language: 'de' })
})
it('the WAV path sends German to nova-3', async () => {
  await transcribeWavWithDeepgram(Buffer.from('wav'), 'audio/wav', 'de')
  expect(query(urls[0])).toMatchObject({ model: 'nova-3', language: 'de' })
})
it('the twins hold the same codes in the same order', () => {
  expect([...VOICE_WAV_LANGS]).toEqual([...VOICE_LANGS])
})
```
The last two pass before the change (the WAV call does not gate; the twins are equal at six): they pin the model decision and the twin rule.

`backend/src/routes/voice.test.ts`, inside `describe('POST /api/voice/stt')`: `it('transcribes a clip in German when the caller says lang=de')`: an `app.inject` like `send` but with url `${VOICE_STT_PATH}?lang=de`; expect status 200, `res.json().data.lang` `'de'`, and `transcribeWavWithDeepgram` called with `(expect.any(Buffer), 'audio/wav', 'de')`.

`backend/src/routes/cursor.test.ts`: mock `../lib/deepgramWav.js` as `voice.test.ts` does (`transcribeWavWithDeepgram` resolved to `'hallo'`); build `Fastify()` with `setErrorHandler(errorHandler)` and `register(cursorRoutes)`; set `env.CURSOR_STT_API_KEY = 'test-key'` in `beforeEach` and restore it in `afterEach`; send a one-file multipart (`name="file"`, `audio/wav`) with header `api_key: test-key`.
- `it('passes lang=de on the query through to Deepgram')`: url `${CURSOR_STT_PATH}?lang=de` → 200, `data.lang` `'de'`, `transcribeWavWithDeepgram` called with `(expect.any(Buffer), 'audio/wav', 'de')`.
- `it('passes a lang=de form field through to Deepgram')`: no query; a `lang` form field `de` placed before the file part → the same expectations.

- [ ] **Step 3: Run them and see them fail.**
Run: `cd backend && npm test -- src/lib/deepgramLangs.test.ts src/routes/voice.test.ts src/routes/cursor.test.ts`
Expected: FAIL: `normalizeLang('de')` is `'en'`; the PCM query's language is `'en'`; voice gives `lang: 'en'`; cursor gives `lang: 'vi'`.

- [ ] **Step 4: Commit the red tests.**

- [ ] **Step 5: Add `'de'` last to `VOICE_LANGS` and `VOICE_WAV_LANGS`.** In `deepgram.ts`, the comment above `VOICE_LANGS` stops calling it "the ONE place that list lives" and stops naming a firmware `LANGS` table: it names its twin `VOICE_WAV_LANGS` in `lib/deepgramWav.ts`, the apps that offer the list (`cli/src/devices/client.ts`, `desktop/lib/devices/device_settings.dart`, `device-app/src-tauri/src/types.rs`, `mobile/lib/phone/voice_language.dart`, `tui/src/hardware.rs`), and says the firmware keeps no list: it stores and sends the code it is given. In `deepgramWav.ts`, "Six short strings" becomes "Seven". The model choice (`vi` → `nova-2`, else `nova-3`) does not change.

- [ ] **Step 6: Run them and see them pass, then the typecheck.**
Run: the Step 3 command, then `cd backend && npm run typecheck`.
Expected: PASS; no type errors.

- [ ] **Step 7: Commit.**

**Gates:** PR CI `backend-desk` (`npm test`) and `backend-integration`. No local-only backend gate.

---

### Task 2: CLI's Harness Device line accepts `de`

**Effort:** medium.
**Depends on:** none.
**Platforms:** macOS, Windows, Linux (`harness hardware watch`, the process Harness Device runs).

**Files:**
- Modify: `cli/src/devices/client.ts` (`VOICE_LANGS`; the comment above it; "exactly one of the six" in the Voice language item's comment)
- Test: `cli/src/devices/client.spec.ts`

**Interfaces:**
- Produces: `VOICE_LANGS = ['en', 'vi', 'es', 'fr', 'ja', 'it', 'de'] as const`; a stdin line `{"voiceLang":"de"}` becomes `harness_device_settings` with `patch: { voiceLang: 'de' }`.

- [ ] **Step 1: Install.** `cd cli && npm ci`.

- [ ] **Step 2: Write the failing test.** In `'lines that are not exactly one of the six languages send nothing'`: retitle it "seven"; replace `'{"voiceLang":"de"}'` in the refused lines with `'{"voiceLang":"pt"}'`; the accepted loop becomes `['en', 'vi', 'es', 'fr', 'ja', 'it', 'de']` and the expected patches end with `{ voiceLang: 'de' }`. In `'a voiceLang prints without muted, and a code outside the six that keeps the pattern prints too'`: retitle it "seven" and use `'pt'` for `'de'` in both the input list and the printed line.

- [ ] **Step 3: Run it and see it fail.**
Run: `cd cli && npx vitest run src/devices/client.spec.ts -t "voiceLang|languages"`
Expected: FAIL: the `de` line sends nothing, so 6 voice frames, not 7.

- [ ] **Step 4: Commit the red test.**

- [ ] **Step 5: Add `'de'` last to `VOICE_LANGS`.** The comment above it names the backend's `VOICE_LANGS` and Desktop's list as now; "the six" becomes "the seven" in the Voice language item's comment.

- [ ] **Step 6: Run the file and the typecheck.**
Run: `cd cli && npx vitest run src/devices/client.spec.ts && npx tsc --noEmit`
Expected: PASS.

- [ ] **Step 7: Commit.**

**Gates:** PR CI `cli-tests`, and `windows-e2e` (x64) since `cli/src/devices/` selects it. `cli/src/devices/` is under no coverage gate (`test:core` covers `src/core/` and `src/services/`): `python3 scripts/local-checks.py --run` requires none for this path; run it at the final commit and paste its output in the PR.

---

### Task 3: Desktop offers Deutsch

**Effort:** high (a click-through widget test through `AppSelectField`'s menu).
**Depends on:** none.
**Platforms:** macOS, Windows, Linux. Not the browser app: `devicesEnabled` is `!kIsWeb && !kViewerMode`.

**Files:**
- Modify: `desktop/lib/devices/device_settings.dart` (the Voice language `options`, the known-code list beside them, `_languageLabel`)
- Test: `desktop/test/devices_screen_test.dart`
- Modify (test helper): `desktop/test/devices_controller_test.dart` (`deviceStatus` gains `String voiceLang = 'en'`, written into `settings.voiceLang`)

**Interfaces:**
- Consumes: `deviceStatus(id, {..., String voiceLang = 'en'})`, `report(dial, devices)`, the screen's `pump` helper.
- Produces: `SelectOption(value: 'de', label: 'Deutsch')` last; `'de'` in the known-code list; `'de': 'Deutsch'` in `_languageLabel`.

- [ ] **Step 1: Install.** `cd desktop && flutter pub get`.

- [ ] **Step 2: Write the failing tests** in `devices_screen_test.dart` (import `package:harness/shared/widgets/app_select_field.dart`):
- `testWidgets('Voice language: a person picks Deutsch and the dial is sent de')`: a controller whose `sendSettings` records `(id, patch)` into `sent`; `report(dial, [deviceStatus('a')])`; `pump`; tap `device-card-<key>`; `pumpAndSettle`; `final field = find.byWidgetPredicate((w) => w is AppSelectField<String>)`; `ensureVisible(field)`, tap it, `pumpAndSettle`; tap `find.text('Deutsch').last`; `pump`. Expect `sent` has length 1, `sent.single.$1 == 'a'`, `sent.single.$2 == {'voiceLang': 'de'}`.
- `testWidgets('Voice language: a dial holding de shows Deutsch when it cannot be changed')`: `report(dial, [deviceStatus('a', voiceLang: 'de', updating: '0.0.102')])`; `pump`; tap its card; expect `find.text('Deutsch')` finds one widget, `find.text('de')` finds nothing, and no `AppSelectField<String>`.

- [ ] **Step 3: Run them and see them fail.**
Run: `cd desktop && flutter test test/devices_screen_test.dart --plain-name "Voice language:"`
Expected: FAIL: no `Deutsch` in the open menu; the read-only label says `de`.

- [ ] **Step 4: Commit the red tests.**

- [ ] **Step 5: Add Deutsch** last in the options, `'de'` last in the known-code list, `'de': 'Deutsch'` last in `_languageLabel`.

- [ ] **Step 6: Run the file and analyze.**
Run: `make desktop-test ARGS="test/devices_screen_test.dart test/devices_controller_test.dart --workers 2"` from the repo root, then `cd desktop && flutter analyze lib/devices/device_settings.dart test/devices_screen_test.dart test/devices_controller_test.dart`.
Expected: PASS; no issues.

- [ ] **Step 7: Commit.**

**Gates:** PR CI `desktop-tests` and `device-app-desktop` (`desktop/lib/devices/` selects it). No macOS-specific file changes, so the `desktop-macos` local check is not required. Design doc: no new element (one more option in an existing field), so `desktop/design/desktop-design-system.md` and its gallery do not change.

---

### Task 4: Harness Device menu lists Deutsch

**Effort:** medium.
**Depends on:** none.
**Platforms:** macOS, Windows, Linux.

**Files:**
- Modify: `device-app/src-tauri/src/types.rs` (`VoiceLang::De`; `ALL: [VoiceLang; 7]`; `code`, `name`; comments counting six; tests `a_status_line_carries_voice_lang`, `the_six_voice_languages`)
- Modify: `device-app/src-tauri/src/main.rs` (`menu_id`: `Voice(VoiceLang::De) => "voice_de"`; test `every_menu_action_has_its_own_id`)
- Modify: `device-app/src-tauri/src/watch.rs` (comment "one of six fixed lines"; test `a_voice_line_reaches_the_watch`)
- Modify (comments only): `device-app/src-tauri/src/model.rs`, `device-app/src-tauri/src/app.rs` ("outside the six" → seven)

**Interfaces:**
- Produces: `VoiceLang::De`, `code() == "de"`, `name() == "Deutsch"`, last in `VoiceLang::ALL`; menu id `voice_de`.

- [ ] **Step 1: Install.** `cd device-app/ui && npm ci && npm run build` (the binary's tests in `main.rs` embed `ui/dist`).

- [ ] **Step 2: Write the failing tests** (each compiles before the change):
- `types.rs`: new `#[test] fn german_is_the_seventh_voice_language()`: `assert_eq!(VoiceLang::from_code("de").map(VoiceLang::name), Some("Deutsch"))` and `assert_eq!(VoiceLang::ALL.last().map(|l| l.code()), Some("de"))`. In `a_status_line_carries_voice_lang` and `the_six_voice_languages`, the outside-the-list codes use `"pt"` for `"de"`.
- `main.rs` `every_menu_action_has_its_own_id`: `menu_action("voice_de")` becomes `assert_eq!(menu_action("voice_de").map(menu_id), Some("voice_de"))`; add `assert_eq!(menu_action("voice_pt"), None)`; `ids.len()` 17 → 18.
- `watch.rs` `a_voice_line_reaches_the_watch`: add `r#"{"voiceLang":"de"}"#` last to `lines`.

- [ ] **Step 3: Run them and see them fail.**
Run: `cd device-app/src-tauri && CARGO_TARGET_DIR=~/.cache/harness-device-target cargo test --locked -- voice every_menu_action_has_its_own_id`
Expected: FAIL: `from_code("de")` is `None`; `voice_de` has no action; 17 ids; the watch's stdin has no `de` line.

- [ ] **Step 4: Commit the red tests.**

- [ ] **Step 5: Add `De`** last to `VoiceLang`, `ALL` (length 7), `code` (`"de"`) and `name` (`"Deutsch"`), and `voice_de` to `menu_id`. Rename `the_six_voice_languages` to `the_seven_voice_languages` with both arrays ending in `"de"` / `"Deutsch"`. Comments that say "six" in the five files say seven.

- [ ] **Step 6: Run the crate's tests.**
Run: `cd device-app/src-tauri && CARGO_TARGET_DIR=~/.cache/harness-device-target cargo test --locked`
Expected: PASS (lib and bin).

- [ ] **Step 7: Commit.**

**Gates:** PR CI `device-app-checks` (Linux, Windows `--lib`) and `device-app-e2e` (`linux.sh`, `windows.ps1`). By hand, required for any `device-app/` change: the Step 6 `cargo test --locked` on a Mac (PR CI does not compile the macOS code); record it in the PR. `macos.sh` is not needed: nothing about install, start, front app, tray or update changes.

---

### Task 5: Phone offers Deutsch and defaults to it on a German phone

**Effort:** medium.
**Depends on:** none.
**Platforms:** iOS, Android.

**Files:**
- Modify: `mobile/lib/phone/voice_language.dart` (`voiceLanguages`)
- Test: `mobile/test/voice_encoding_test.dart`
- Test: `mobile/test/voice_language_store_test.dart`

(`mobile/test/phone_edge/voice_units_test.dart` lists no languages and uses no `de`: unchanged.)

**Interfaces:**
- Produces: `(code: 'de', name: 'Deutsch')` last in `voiceLanguages`; `isVoiceLanguage('de')`, `voiceLanguageName('de') == 'Deutsch'`, `defaultVoiceLanguage([Locale('de', 'DE')]) == 'de'`.

- [ ] **Step 1: Install.** `cd mobile && flutter pub get`.

- [ ] **Step 2: Write the failing tests.**
- `voice_encoding_test.dart` `'the languages offered are exactly the ones the backend serves'`: the list ends `'it', 'de'`; add `expect(voiceLanguageName('de'), 'Deutsch')`.
- `voice_language_store_test.dart`: new `test('a German phone defaults to German')`: `expect(store(locales: const [Locale('de', 'DE')]).value, 'de')`. In `"the phone's language is the default…"` use `Locale('pt')` for `Locale('de')`; in `'a language the backend does not serve is refused'` use `'pt'` for both `'de'`s.

- [ ] **Step 3: Run them and see them fail.**
Run: `cd mobile && env -u TMUX flutter test test/voice_encoding_test.dart test/voice_language_store_test.dart`
Expected: FAIL: the list has six codes; the `de_DE` phone defaults to `en`.

- [ ] **Step 4: Commit the red tests.**

- [ ] **Step 5: Add `(code: 'de', name: 'Deutsch')`** last to `voiceLanguages`.

- [ ] **Step 6: Run them and analyze.**
Run: the Step 3 command, then `cd mobile && flutter analyze lib/phone/voice_language.dart test/voice_encoding_test.dart test/voice_language_store_test.dart`.
Expected: PASS; no issues.

- [ ] **Step 7: Commit.**

**Gates:** PR CI `mobile-checks`. No local-only mobile gate.

---

### Task 6: TUI lists Deutsch

**Effort:** medium.
**Depends on:** none.
**Platforms:** macOS, Linux (`release-tui.yml`), Windows (`harness-tui.exe` in the CLI's Windows payload).

**Files:**
- Modify: `tui/src/hardware.rs` (`LANGUAGES`; its tests)

**Interfaces:**
- Consumes: the test module's `app()`, `status(brightness)`, `select(app, machine)`, `push`, `fill(&App, &mut Picker)`, `choose(&mut App, Picker, &str)`.
- Produces: `("de", "Deutsch")` last in `LANGUAGES`.

- [ ] **Step 1: Write the failing test.** New `#[test] fn german_is_a_language_row_and_choosing_it_sends_de()`: `push(&mut app, "local", "dial_status", &status(40))`; `select(&mut app, "local")`; `app.hardware.field = Some("voiceLang")`; `fill` a `Picker::new("Devices", "Search")`; assert the last `language:` row is `id == "language:de"` with `label == "Deutsch"`; `choose(&mut app, picker, "language:de")`; assert `app.hardware.sent.last() == Some(&("local".into(), "harness_device_settings".into(), json!({"id":"usb-1","patch":{"voiceLang":"de"}})))`. In `missing_firmware_settings_never_invent_defaults_and_future_language_is_preserved`, use `"pt"` for `"de"` (and `"pt (current)"`).

- [ ] **Step 2: Run it and see it fail.**
Run: `cd tui && cargo test --locked hardware::`
Expected: FAIL: no `language:de` row.

- [ ] **Step 3: Commit the red test.**

- [ ] **Step 4: Add `("de", "Deutsch")`** last to `LANGUAGES`.

- [ ] **Step 5: Run the crate's tests.**
Run: `cd tui && cargo test --locked`
Expected: PASS.

- [ ] **Step 6: Commit.**

**Gates:** PR CI `tui-test` and `windows-e2e` (x64; `tui/` selects it). TUI native fixtures run in the TUI release, optional locally.

---

## Verification

**End-to-end checks: none.** Every change is one more entry in a list whose path is already covered end to end with another code, and each task's unit test proves its list carries `de`:
- the daemon accepts any code that matches `^[a-z]{2}(?:-[A-Z]{2})?$` (`cli/src/lib/harnessDevices.ts`) and the firmware stores and sends any code under `CFG_VLANG_MAX`, so neither changes;
- `cli/e2e/hardwareWatch.e2e.ts` already carries a Voice language line through a real daemon on a throwaway home and a fake dial (with `vi`);
- the backend's route tests prove `lang=de` reaches the Deepgram call with `language=de` and `model=nova-3`.

The one check that would add something, a real German utterance through Deepgram, needs the production key (spec: no live Deepgram check in this branch). It is decision 1 below, not a planned check.

What runs on GitHub by itself on the pull request: `backend-desk`, `backend-integration`, `cli-tests`, `windows-e2e` (x64), `desktop-tests`, `device-app-desktop`, `device-app-checks`, `device-app-e2e`, `mobile-checks`, `tui-test`. By hand, on a Mac: Task 4's `cargo test --locked`. No workflow is added or proposed.

## Release

Nothing is released from this branch. After the merge, each component that reaches people needs its own release, in this order:

| Order | Component | Needed for German? | Release |
|---|---|---|---|
| 1 | Backend | Yes, first: until it knows `de`, every app's `de` is transcribed as English | `make release-backend` (patch bump, tags `vX.Y.Z_backend`; `production-be-build.yaml` builds the image, ArgoCD rolls it out) |
| 2 | CLI | Yes, before the device app: an older `harness hardware watch` drops Harness Device's `{"voiceLang":"de"}` line. Its Windows payload also carries the Windows TUI | `make release-cli` (tags `vX.Y.Z_cli`; `release.yml` bundles, publishes to GCS, builds the Windows payload via `windows.yml`, cuts the GitHub Release) |
| 3 | Desktop | Yes, to offer Deutsch. Needs only the backend (the daemon passes any code) | `make release-desktop` (tags `vX.Y.Z_desktop`); `ARGS="--prepare"` from the final pushed branch while checks run |
| 4 | Harness Device | Yes, to list Deutsch; after the CLI | `make release-device` (tags `vX.Y.Z_device`, starts `release-device.yml`). macOS only unless `ARGS="--platforms all"`; once Windows and Linux are live, `publish` refuses a macOS-only release (device-app/RELEASE.md) |
| 5 | Mobile | Yes, to offer Deutsch and default a German phone to it. Needs only the backend | iOS: bump `+N` in `mobile/pubspec.yaml`, then `bash mobile/scripts/release-ios.sh` (build, validate, upload to App Store Connect). Android: `bash mobile/scripts/release-android.sh`, then upload the `.aab` by hand in Play Console (mobile/RELEASE.md) |
| 6 | TUI (macOS, Linux) | Yes, to list Deutsch. Needs only the backend | bump `version` in `tui/Cargo.toml` (0.1.46 now; `release-tui.yml` refuses an unchanged version) in its own commit on `main`, then `gh workflow run release-tui.yml` |

Desktop, mobile and TUI can go in any order after the backend. Firmware, the browser app (no Devices screen on the web) and docs need no release.

## Decisions

1. No live Deepgram check in this branch. Once the backend release is live, the orchestrator asks Diego to say one German sentence on his dial (orchestrator, 2026-12-02).
