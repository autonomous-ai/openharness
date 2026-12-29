# German as a voice language: design

Date: 2026-12-02. Branch: `feat/voice-german`.

## Goal

A person can pick German (`de`, shown as "Deutsch") as their voice language wherever the other six languages
(en, vi, es, fr, ja, it) are offered today, and what they say is transcribed as German. Italian was added the
same way; German follows it exactly.

## Model

Deepgram's models page (developers.deepgram.com/docs/models-languages-overview, read 2026-12-02) lists German
under `nova-3` monolingual as `de`, `de-DE`, `de-AT` (and `de-CH`), and under `nova-2` as `de`. So `de` stays on
`nova-3` in both paths, like every language but Vietnamese: no model change. There is no live Deepgram check in
this branch (it would need the production key). Once the backend release is live, Diego says one German sentence
on his dial: that is the live check (orchestrator, 2026-12-02).

## Every place the list lives

| Component | File | Change |
|---|---|---|
| Backend | `backend/src/lib/deepgram.ts` `VOICE_LANGS` | add `de`; fix the comment that names a firmware `LANGS` table which does not exist: name the real twins |
| Backend | `backend/src/lib/deepgramWav.ts` `VOICE_WAV_LANGS` | add `de` (its twin) |
| Backend | `routes/cursor.ts`, `routes/voice.ts`, `lib/deviceWs.ts` | none: they gate on the two lists above |
| CLI | `cli/src/devices/client.ts` `VOICE_LANGS` (Harness Device menu lines) | add `de`; "six" in comments becomes seven |
| Desktop | `desktop/lib/devices/device_settings.dart` (options, the known-code list, the read-only label) | add `de` / `Deutsch`; the three now read one map, `_voiceLanguages` (final review) |
| Device app | `device-app/src-tauri/src/types.rs` `VoiceLang` | add `De` (`de`, `Deutsch`); `ALL` grows to 7 |
| Mobile | `mobile/lib/phone/voice_language.dart` `voiceLanguages` | add `(code: 'de', name: 'Deutsch')`; a German phone then defaults to German |
| TUI | `tui/src/hardware.rs` `LANGUAGES` | add `("de", "Deutsch")` |
| Firmware (round dial, Harness Pro) | `config_store.c`, `cable_client.c`, `pro_cable.c` | none: both store and send any code under `CFG_VLANG_MAX`; neither has a list or picker |
| Docs | none list the languages | none |

Order: Deutsch goes last, after Italiano, as Italiano went after 日本語.

Not changed: `cli/src/cable/cableHost.ts` `voiceLang()` proposes only `vi` or `en` from `LANG`; it proposes no
fr, ja or it either, and the dial states its own choice on every capture. German follows Italian there too.

## Tests (red first, each where the list lives)

- Backend: `normalizeLang('de')` is `de`; `/api/voice/stt?lang=de` and `/api/cursor/stt` with `lang=de` reach Deepgram
  with `language=de` and `model=nova-3`.
- CLI: `client.spec.ts`'s seven-language line test includes `de`.
- Desktop: a widget test opens the Voice language field, picks Deutsch and sees `{'voiceLang': 'de'}` sent; a
  dial holding `de` shows "Deutsch" when not editable.
- Device app: `VoiceLang::ALL` codes and names include `de` / `Deutsch`; the menu lists it.
- Mobile: `de` is a voice language, named Deutsch, and a `de_DE` phone defaults to `de`.
- TUI: the hardware settings list a `language:de` row named Deutsch, and choosing it sends `de`.

## Platforms

macOS, Windows, Linux for CLI, Desktop, TUI and the device app; iOS and Android for mobile. The change is data
in each list; no platform branch.

## Release

None in this branch. Backend first, since the apps' new choice is transcribed as English until the backend
knows `de`.
