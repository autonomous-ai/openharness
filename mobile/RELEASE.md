# Releasing the mobile app

The App Store record is **Autonomous Harness** (`ai.autonomous.harness.ios`, team 54DJVWMJCC —
Autonomous Inc.). Everything up to [Android](#android--google-play) is the iOS side; the desktop app
ships from `desktop/RELEASE.md` on its own tags and shares nothing with this.

## The two numbers that decide whether an upload is visible at all

App Store Connect keys a build on the pair `(CFBundleShortVersionString, CFBundleVersion)` — in
`pubspec.yaml` that is `version: 1.0.0+2`, so `1.0.0` and `2`.

- **Bump the `+N` before every upload.** A pair ASC has already seen is refused, and the refusal
  arrives *by email* — the ASC UI shows nothing at all, which is exactly what "I uploaded it and
  nothing happened" looks like.
- **The short version must match the ASC version record.** A build uploaded as `1.0.0` never appears
  under a version record called `1.0`: the Build section stays empty and the version cannot be
  submitted. Rename one so the two strings are identical.

## Upload

One command. Credentials are already on the release Mac, so there is nothing to export:

```bash
bash mobile/scripts/release-ios.sh                 # build -> validate -> upload
bash mobile/scripts/release-ios.sh --validate-only # rehearse, upload nothing
bash mobile/scripts/release-ios.sh --skip-build    # upload what the last build left in build/ios
```

The build is `flutter build ios --config-only` followed by `xcodebuild archive` and
`-exportArchive`, not `flutter build ipa`: Flutter cannot hand xcodebuild an API key, so on a Mac with
no signing certificate and no Xcode account it failed at signing whatever key was configured.

The archive is **unsigned**; the export signs the app and its frameworks with the team's Apple
Distribution certificate. Signing the archive would need an Apple Development certificate on the Mac,
and the shared release account (`mobile.dev@autonomous.ai`) has used up its quota of those — Xcode
answers "Choose a certificate to revoke", and revoking one breaks whichever Mac holds it. Runner has
no entitlements file, so the export's own entitlements are all the app needs.

### Where the credentials live, and why not here

```
~/.appstoreconnect/harness-release.env          ASC_KEY_ID + ASC_ISSUER_ID   (chmod 600)
~/.appstoreconnect/private_keys/AuthKey_<ASC_KEY_ID>.p8   the private key    (chmod 600)
```

The script sources that `.env` whenever the environment does not already carry the values, so CI can
still pass them in. **They are deliberately not written into this file.** This repo is public, and a
Key ID plus an Issuer ID are precisely the two halves a leaked `.p8` would need to become a working
App Store Connect session — the repo's own `.gitignore` already refuses `*.p8` and `.env*`, and
putting the other halves in Markdown would walk straight around that.

Setting up a second machine: create a Team Key at App Store Connect ▸ Users and Access ▸ Integrations
▸ App Store Connect API (role **Admin**), drop the one-time `.p8` download into
`~/.appstoreconnect/private_keys/`, and write the two ids into the `.env` above. That is the whole
setup: the script hands the same key to the export, which signs with the team's cloud-managed
distribution certificate — nothing to sign into Xcode, nothing to import into the keychain. An App
Manager key uploads but cannot sign that way. An Apple ID plus an **app-specific** password
(`ASC_USERNAME` / `ASC_APP_PASSWORD`) uploads too, but then signing needs the account in Xcode (below).

The script validates before uploading, which is what catches a duplicate build number or a missing
icon size in thirty seconds instead of in an email twenty minutes later.

### Upload with an existing Xcode account

With neither credential set, the script signs **and** uploads with the Apple account signed into
Xcode ▸ Settings ▸ Accounts (a member of the Autonomous Inc. team): it archives as above, then runs
`xcodebuild -exportArchive -allowProvisioningUpdates` with `method = app-store-connect`,
`destination = upload`, `signingStyle = automatic`, `teamID = 54DJVWMJCC` and
`manageAppVersionAndBuildNumber = false` on `mobile/build/ios/archive/Runner.xcarchive`. Nothing is
validated first — altool cannot borrow Xcode's session — so `--validate-only` refuses this path, and
a duplicate build number shows up as the upload failing.

The Mac must be unlocked, as Xcode can't read its account behind a locked screen: the script looks
before it builds, and stops there if it is locked. If the screen locks during the build, the signing
fails and the archive is kept: unlock the Mac and finish with `--skip-build`.

Build 49 used this path, by hand. Apple accepted the upload and started processing it. Xcode reported a
non-blocking missing dSYM for the vendored WebRTC framework; native crashes inside that framework
may lack symbolicated stacks until the matching symbols are supplied.

### Already uploaded

| Build | When | Where it went |
| --- | --- | --- |
| `1.0.0 (2)` | 2026-09-16 | TestFlight. Universal (iPhone + iPad) — superseded |
| `1.0.0 (3)` | 2026-09-16 | TestFlight. **iPhone only** |
| `1.0.0 (4)` | 2026-09-16 | TestFlight. Adds agent/machine search (`feat/mobile-search`) |
| `1.0.0 (5)` | 2026-09-16 | TestFlight. Agent creation flow; Machines tab pairs/unpairs |
| `1.0.0 (6)` | 2026-09-16 | TestFlight. Custom voice input on a terminal tap — misheard Vietnamese, removed for the keyboard's own dictation |
| `1.0.0 (7)` | 2026-09-17 | TestFlight. Voice input back, transcribed by the backend (`/api/voice/stt`); opens on the last agent's terminal |
| `1.0.0 (8)` | 2026-09-17 | TestFlight. Search grouped by folder, most recent first, one-bar field; keyboard only from a tap on the prompt; hold-to-talk mic; slimmer terminal chrome |
| `1.0.0 (9)` | 2026-09-17 | TestFlight. Terminal chrome rebuilt around a search bar, header folds away on scroll, ⋯ sheet grouped into Agent / Machines / App |
| `1.0.0 (10)` | 2026-09-17 | TestFlight. Smoother swipes and scrolling: parked and keyboard-sliding terminals keep painting; the header folds over the terminal instead of resizing it |
| `1.0.0 (11)` | 2026-09-17 | TestFlight. Agents either side of the one on screen open in advance, so a swipe lands on output instead of "Attaching…" |
| `1.0.0 (12)` | 2026-09-18 | TestFlight. Named OpenHarness on the home screen and in the app; Backspace on the phone erases text typed on the desktop; Machines moved into the ⋯ sheet; hold-to-talk hardened |
| `1.0.0 (13)` | 2026-09-18 | TestFlight. Search reads what agents said (the desktop's content index), recent first; Vietnamese Telex in the search field; terminal search has no Cancel, and the terminal holds still as it closes |
| `1.0.0 (14)` | 2026-09-18 | TestFlight. Voice sends on the second tap again — as a composer turn, not keystrokes Codex read as a paste and left unsent; the terminal scrolls again after New Agent → back |
| `1.0.0 (15)` | 2026-09-18 | TestFlight. The floating mic, Search and + are always there, on a see-through background |
| `1.0.0 (17)` | 2026-09-18 | TestFlight. The terminal holds still as the keyboard opens. (16 went to Play only) |
| `1.0.0 (18)` | 2026-09-18 | TestFlight. Tab, clear and `/` on the terminal's key bar; account-wide agents list in the terminal sheet; the phone sheet no longer cuts off its last rows |
| `1.0.0 (19)` | 2026-09-18 | TestFlight. The floating mic, Search and + sit on frosted glass, so they stand out from the output under them |
| `1.0.0 (20)` | 2026-09-21 | TestFlight. The phone holds only the agent on screen: the two beside it are no longer opened in advance, and the one swiped away from is closed — each hands its terminal back to the desktop. Voice keeps the audio at both ends of a take |
| `1.0.0 (21)` | 2026-09-21 | TestFlight. The account's tabs reach the phone: a swipe stays inside the tab you are in, the tabs themselves sit behind a mark beside `⋯`, and an agent started here joins that tab |
| `1.0.0 (22)` | 2026-09-21 | TestFlight. Named **Harness** on the home screen and in the app, with a new icon; the terminal runs to the bottom edge of the screen; only an explicit Take control press claims a terminal from the desktop |
| `1.0.0 (23)` | 2026-09-21 | TestFlight. The tabs mark unrolls the account's tabs as a rail of names under the header — the tab you are in wears a bar under its name — instead of opening a sheet; picking one switches and puts the rail away |
| `1.0.0 (24)` | 2026-09-21 | TestFlight. The tabs mark brings a panel up from the bottom: the account's tabs as a row of names, and the agents of the one picked as cards beside each other. A name changes the cards alone — another tab can be read into without leaving the terminal you are in — and a card is what opens an agent |
| `1.0.0 (25)` | 2026-09-22 | TestFlight. Opening an agent takes its terminal again: no read-only stream and no "Take control" band in front of an agent a desktop has open, including the one the app opens on. The band is left for the case it is about — a terminal taken back off this phone |
| `1.0.0 (26)` | 2026-09-22 | TestFlight. The tabs panel lists a tab's agents DOWN the page, as the rows the Agents tab draws, instead of as cards read sideways through a letterbox |
| `1.0.0 (27)` | 2026-09-22 | TestFlight. The tabs panel keeps one height — half the screen — whatever the tab holds, so reading a tab of one agent after a tab of six no longer moves the names along its top |
| `1.0.0 (28)` | 2026-09-22 | TestFlight. Search rebuilt on the desktop's own box: `>` commands, `#` projects, `@` machines and `?` help, and the desktop's ranking behind them, so a query that finds an agent on the laptop finds the same agent here. A result draws its identity as marks — engine, machine, folder, branch — instead of one run of text, and drops the square glyph and the age the desktop never had. Stopped harnesses are listed again, with `Stopped` on the row and a tap that brings one back; the field sits on the keyboard rather than above a strip of terminal |
| `1.0.0 (29)` | 2026-09-22 | TestFlight. The new logo reaches the phone — build 28 shipped the crop it superseded. `⋯` beside the tabs grid stands up as `⋮`, and the two marks move apart far enough to hold a whole touch target each: at the old spacing their 44pt reaches overlapped by 6pt and the row hit-tests backwards, so `⋯` answered for the right-hand sixth of the tabs mark and the tabs mark did not |
| `1.0.0 (33)` | 2026-09-23 | TestFlight. Opens on the agent it was left on, even while the machine is still verifying terminals; a Stopped row resumes its saved conversation (`agent_resume`, sealed as E2EE) instead of failing, and stopped work with no conversation reads `Resume unavailable`; other rows no longer read `No terminal` during a resume; the app wears Logo Harness_4 |
| `1.0.0 (34)` | 2026-09-23 | TestFlight. The search sheet opens on the desktop Harness Monitor's order (most recently active first) and names agents as the desktop does (`Untitled Pane` for a CLI-made name); rows show age, trouble, machine · folder · branch, and tokens / edits / PRs; New Harness asks the Git questions a window asks |
| `1.0.0 (35)` | 2026-09-23 | TestFlight. New Harness touch-ups (`bubu/mobile-new-harness-touch`); the confirm dialog sits on the app's dialog veil |
| `1.0.0 (36)` | 2026-09-23 | TestFlight. The mic becomes a morphing capsule: a live waveform and take timer while listening, and its own face for busy, sending, sent and retry; notices wrap to whole sentences and clear themselves |
| `1.0.0 (37)` | 2026-09-24 | TestFlight. When the agent left on has been paused, the app opens the most recently active one — the desktop monitor's order — instead of the oldest; the banner over a terminal another app drives names that machine ("MacBookPro2021.local is using this terminal") when its CLI says who holds it |
| `1.0.0 (38)` | 2026-09-24 | TestFlight. Tabs only: the "Other" group is gone, and a launch that cannot reopen the last agent opens the tab the phone was last in, on its first agent; search results follow the desktop's rules (every engine its machine can resume reads Paused and resumes, not "Resume unavailable"), and the terminal header reads like the desktop's pane header — the session's title, the repository rather than a worktree's folder, and no placeholder branch |
| `1.0.0 (39)` | 2026-09-24 | TestFlight. Notices, as the dial gives them: an agent that finishes a turn or asks a question while you are elsewhere chimes, wears an unread mark, and — with the app in the background — posts a system notification (local, so only while iOS keeps the app alive); opening the agent takes its notice down. Codex's queued questions get an Answer band, with Enter on the key bar and hints for keys a phone lacks. New Harness asks what the desktop's launcher asks, Approvals included. The terminal header names the machine. A launch whose desk answers after its machines no longer sits on "Opening your tabs…" until the next desk poll |
| `1.0.0 (40)` | 2026-09-24 | TestFlight. Each desk tab pill wears the unread dot of its agents — amber when one is waiting on you, blue when one finished — so the tab to open is visible before opening it; opening an agent now takes its mark (and its notice) down whichever way it was opened, including an agent with no terminal attached yet, which kept its dot beside the ✓ in 39 |
| `1.0.0 (42)` | 2026-09-24 | TestFlight. Sign-in stays in the app: the email, then the 4-digit code sent to it (the Autonomous account API, as the Autonomous companion app signs in) — no browser and no loopback callback, which is what Play's reviewer could not get past. The New tab sheet groups agents by machine; the key bar carries its own modifiers and answers the thumb; Search stays reachable, and reaches the bottom of the screen, with the keyboard up. (41 went to Play only) |
| `1.0.0 (43)` | 2026-09-25 | TestFlight. Relay frames to a machine are sealed under the connection's E2EE session whenever the machine asks for it (`strictDown`, security issues OH-1/OH-10, #344); key hints move into the key bar; the keyboard comes back with the app after switching away; an opt-in setting holds the connection while the app is off screen |
| `1.0.0 (45)` | 2026-09-25 | TestFlight. The unread mark goes red and moves to the end of its row; the search sheet opens at full height; the opt-in "hold the connection while off screen" setting from 43 is taken back out (its foreground service needed a permission-and-notification walkthrough that cost more than the reconnect it saved). 44 was bumped but not recorded, so it is skipped |
| `1.0.0 (46)` | 2026-09-25 | TestFlight. The search sheet lifts to full screen while a search is typed; a machine that locks out remote-password attempts says so (OH-5, #353); the browser setup links are gone (OH-2, #348) |
| `1.0.0 (47)` | 2026-09-25 | TestFlight. The tabs/search sheet closes the easy way: Close beside the field, a pull of 120pt instead of half the screen, and a pull from anywhere on a list already at its top. The terminal keeps a snapshot's colours as tmux carried them (a wrapped dim line no longer turns bright after a resize or reconnect) — the fix is in the CLI, so it shows once the machine runs it; a truncated 38/48 colour no longer fails the renderer, and palette slot 15 is bright white |
| `1.0.0 (48)` | 2026-09-26 | TestFlight. Paste in the terminal's ⋯ sheet: the clipboard's text as one paste, or, with no text, its image as an attachment (iOS and Android, #321 by jaylfc). The pager no longer counts an agent it is about to close against its cap of open streams, so the page ahead attaches after a swipe |
| `1.0.0 (49)` | 2026-09-28 | TestFlight upload accepted; processing started. Phone polish and cleanup, full recent-first Agent picker, Project/Find search autofocus, collapsed Options with separate Branch/Worktree controls and Model choices, and trusted-device group sync from main. 1,643 offline tests pass; analyzer clean outside existing third-party infos. |
| `1.0.0 (50)` | 2026-09-30 | TestFlight. Light mode, with Dark and Light terminal schemes (#248); an agent's question is answered by tapping its lines; Find gets a tab filter, recaps for the rows on screen, and machine status drawn like harness rows; a new project and its agent are named after the first task (#94). Terminals open over the relay without waiting for p2p, picking an agent redials a machine that had backed off, and the home agent stays while its machine is briefly offline. Camera access that is off links to Settings; analytics are gone. Built from `feat/mobile-ios-android` |
| `1.0.1 (51)` | 2026-10-01 | TestFlight. First build on the 1.0.1 train — 1.0.0 was approved and its train closed, so ASC refused 1.0.0 (51). Faster launch to the first session; tabs named as on the desktop; Find recaps fold behind a chevron; device key log (#518). First upload from an unsigned archive signed on export (`release-ios.sh`, Xcode account). Built from `feat/mobile-ios-android` |
| `1.0.1 (52)` | 2026-10-01 | TestFlight. The launch terminal opens before the agent list; the desktop app, web and CLI sign in by scanning a QR with the phone (#519). Built from `feat/mobile-ios-android` after merging `main` |
| `1.0.1 (55)` | 2026-10-02 | TestFlight. Sign in with Google or Apple (an in-app SFSafariViewController over the loopback, so no Sign in with Apple entitlement); faster launch for large accounts and a full skeleton while it loads; back button on the Computers and device pages; device key codes to compare. ASC refused 54 as already uploaded — someone uploaded a 54 that is not recorded here. Built from `feat/mobile-ios-android` at `f95db4a2` |
| `1.0.1 (56)` | 2026-10-05 | TestFlight. Copy and paste in the terminal (the key strip's `paste` asks iOS `hasImages`, which never brings up the paste prompt); computers and profiles can be renamed, removed and retried; Devices DSH frames sealed as the CLI requires. Built from `feat/mobile-ios-android` at `28e95521` |
| `1.0.1 (57)` | 2026-10-06 | TestFlight. Typing in the terminal no longer lags or drops keys: keys echo locally and go out before the IME resets. Remote scroll is smoother, with a native-like fling and a scroll mirror that follows the finger; the stray cursor is hidden; p2p holds when late relay frames arrive. Onboarding explains its sign-in steps and sign-outs, and scanning a computer's sign-in QR signs the phone in first. Uploaded with the Xcode account from the second Mac; Xcode again reported the non-blocking missing WebRTC dSYM. Built from `feat/mobile-ios-android` at `b896acd8` |
| `1.0.1 (58)` | 2026-10-06 | TestFlight. Remote scroll for Claude Code is faster and steadier: page keys and paced wheels fetch rows, each agent keeps its rows, and rows above are prefetched while idle. The key strip's hide-keyboard key is larger. Onboarding says where Add Phone is and which account to use, offers Scan again after a failed pairing, and shortens the scan page's sign-in hint. Uploaded with the Xcode account (`release-ios.sh`); Xcode again reported the non-blocking missing WebRTC dSYM. Built from `feat/mobile-ios-android` at `8b174045` after merging `main` |
| `1.0.1 (59)` | 2026-10-07 | TestFlight. Onboarding gets exits and shorter sign-in waits (`fix/mobile-onboarding-exits`), on top of 58. Built from `feat/mobile-ios-android` at `421c54d3` |
| `1.0.1 (60)` | 2026-10-07 | TestFlight. Onboarding hardened: one pairing at a time, Scan again and a way out of slow waits, sign-out clears the last account's computers; computer set-up in three steps; iOS local network usage description. Uploaded with the Xcode account (`release-ios.sh`); Xcode again reported the non-blocking missing WebRTC dSYM. Built from `feat/mobile-ios-android` at `1d58a94e` |
| `1.0.2 (61)` | 2026-10-08 | TestFlight. Shows when a computer is asleep instead of loading, polls faster while all are asleep and adds a refresh button; reopens the terminal before the agent list on reconnect; the key strip leads with a question's key hints, Codex glyph hints (`⇧←`) included. ASC refused it as `1.0.1 (61)`: 1.0.1 had been approved, which closes its train, so it went up as 1.0.2. Built from `feat/mobile-ios-android` at `99e17f3d` |
| `1.0.2 (62)` | 2026-10-09 | TestFlight. One-button Connect your computer onboarding (`feat/connect-your-computer`); Google sign-in on iOS reuses Safari's signed-in accounts; swipe left opens Computers and New Harness moves into Find, which opens with the keyboard down. Built from `feat/mobile-ios-android` at `bf8c4b4c` |
| `1.0.3 (63)` | 2026-10-12 | TestFlight. Connect your computer relaid on one left edge, pinned to Computers, with the same set-up steps everywhere; Get it shows the download address to type; New Harness asks which computer, as on desktop. ASC refused it as `1.0.2 (63)`: 1.0.2 had been approved, so it went up as 1.0.3. Built in a separate worktree (`autonomous-harness-release`) from `feat/mobile-ios-android` at `d1d696fc` |
| `1.0.3 (64)` | 2026-10-13 | TestFlight. The new phone onboarding (`feat/mobile-phone-onboarding`): a sign-in welcome with the QR sign-in back and "Use <email>" under the sign-in step, the "On your computer, go to" screen with its set-up steps and sign-out under the account, the "X is ready." moment. Also Settings ▸ Connectors, a new device confirmed once on any trusted device (#1196), and Swarm/Jev code removed. Built from `feat/mobile-ios-android` at `38e8e8ba` |
| `1.0.3 (65)` | 2026-10-13 | TestFlight. A harness's sign-in page (Claude Code's `/login`) opens on the phone and the sign-in goes back to it; the welcome's scan button reads "Scan QR from computer"; Computers shows a refresh button and Settings sits only at home. Built from `feat/mobile-ios-android` at `3dcd4a6f` |
| `1.0.4 (66)` | 2026-10-14 | TestFlight. A simpler welcome (Continue with Google or Apple, then "Continue with email · QR code" as words), a welcome message and pictures; download and sign-in steps under the QR camera; a dropped P2P channel redialled within seconds; a dismissed keyboard stays down; one word per machine state; Privacy settings tidied. ASC refused it as `1.0.3 (66)`: 1.0.3 had been approved, so it went up as 1.0.4. Built from `feat/mobile-ios-android` at `1399b887` |
| `1.0.5 (67)` | 2026-10-15 | TestFlight. The terminal stays on screen while it reconnects, and a socket or stream that goes quiet is redialled or resynced; control is taken before a tapped answer or Interrupt; MCP Accept/Decline dialogs answered; a harness made from Find lands in the tab picked on the chips; the QR camera's first step matches "On your computer, go to"; onboarding stall counting; Phone set-up for a device with no screen. ASC refused it as `1.0.4 (67)`: 1.0.4 had been approved, so it went up as 1.0.5. Built from `feat/mobile-ios-android` at `cf9e70d8` |
| `1.0.6 (68)` | 2026-10-16 | TestFlight. Phone tracking: app_start, page opens, phone requests, connect (user/auto) and resume recovery counted; account sign-in sends `app=harness-mobile`; setup sharing on by default. ASC refused it as `1.0.5 (68)`: 1.0.5 had been approved, so it went up as 1.0.6. Built from `feat/mobile-ios-android` at `92152439` |
| `1.0.7 (69)` | 2026-10-19 | TestFlight. Desktop's harness actions on the phone: clone, fork, change agent, delete with its conversation, stop once its task is done; the New form attaches files, starts a Terminal and says what a held creation waits on; find in terminal; any file sent from the key bar; native-style key caps; hardware-keyboard paste; media previews in the app; remote panes recover after their stream dies; Settings ▸ About links the privacy policy. Went up as 1.0.7 straight away, since 1.0.6 had been submitted. Built from `feat/mobile-ios-android` at `1d2466de` |
| `1.0.7 (70)` | 2026-10-19 | TestFlight, then submitted for App Store review as 1.0.7. The first set-up step reads "Download and install Harness"; terminal menu rows lose their trailing …. Built from `feat/mobile-ios-android` at `1d4ca45c` |
| `1.0.8 (71)` | 2026-10-20 | TestFlight. A + after Find's tab chips opens a new harness in a tab of its own; a held New Harness stops asking once Cancel is pressed, and a launch back to work says what it waited on; a locked Harness OS computer set up on its hotspot in one stay; a spoken sign-in code for devices with no screen; parked machines rechecked less often and not in the background; counts flushed on background, first open, new accounts and testers measured. 1.0.7 had been approved, so it went up as 1.0.8. Built (by another session) from `feat/mobile-ios-android` at `7849fd00`. Approved and on sale on the App Store: released 2026-10-20 22:09 UTC (App Store Connect: 1.0.8 `READY_FOR_SALE`, build 71) |
| `1.0.9 (72)` | 2026-10-21 | TestFlight, then submitted as 1.0.9. The system banner shows while the app is open, and agent questions and turn tiers reach phones over the relay; faster terminal typing over P2P; Change agent hands over the conversation and can switch a busy Claude harness; a Harness OS computer's Version page, its update's restart and Unlock after one; Set up a device under Add computer; a desk tab renamed or closed by holding its chip in Find. Built from `feat/mobile-ios-android` at `9c329760`, the merge of local `main` with origin's #1499 |
| `1.0.10 (73)` | 2026-10-23 | TestFlight. The phone's first session: task chips, one suggestion with a Send button, the keyboard over its task and a mic that sends the prompt, and Desktop's engine choice; a Harness OS computer signed out, its password changed, SSH turned on; Version lists releases and takes a newer OS release only; a pasted image waits for its transcode before uploading. 1.0.9 had been submitted, so it went up as 1.0.10. Built from `feat/mobile-ios-android` at `3c024672` |
| `1.0.11 (74)` | 2026-10-26 | TestFlight. Claude Code scroll keeps up with the finger. 1.0.10 is approved, so it went up as 1.0.11 to carry refreshed App Store screenshots. Built from `feat/mobile-ios-android` at `13b9b38b` |
| `1.0.12 (75)` | 2026-10-30 | TestFlight. A Harness OS computer signs in to GitHub, checks for updates, sets up Intern 3 and offers Computer use; Settings ▸ Experimental with Swarm, off by default; WebSocket reconnects back off; terminal uploads no longer freeze. 1.0.11 had been submitted, so it went up as 1.0.12. Built from `feat/mobile-ios-android` at `3a258bb8` |
| `1.0.12 (76)` | 2026-10-30 | TestFlight. Set up Intern 3 from Computers goes back to that list when done; in Swarm, a calmer Home, a simpler chat, Not delivered yet and Jump to first unread. Built from `feat/mobile-ios-android` at `3ab12ed5` |
| `1.0.12 (77)` | 2026-11-02 | TestFlight. Start opens the new computer's harness, with a keep-on warning while updating and a bar while an agent installs; in Swarm, the floating chat composer, invitations, task steps and chat files up to 256 MB. Built from `feat/mobile-ios-android` at `78c63a84` |
| `1.0.12 (78)` | 2026-11-02 | TestFlight. In Swarm only, nothing else in `mobile/lib` changed since 77: the Buddy tab opens your one Swarm Buddy chat, Home's Sort by and Filter menu and always-on While you were away, a long press on a machine opens its menu. Built from `feat/mobile-ios-android` at `2c6939e6` |
| `1.0.12 (79)` | 2026-11-03 | TestFlight. In Swarm only, nothing else in `mobile/lib` changed since 78: invitations on Home with Join and Not now, Older chats from Home, a project's number counts only its own chat, the Buddy picker says when a machine is paused. Built from `feat/mobile-ios-android` at `e8620dbe` |
| `1.0.12 (80)` | 2026-11-03 | TestFlight. The iPhone joins the Intern 3 setup hotspot itself, and Set up Intern 3 reads a computer whose key is not logged yet as connecting, with a bar, on a slow Wi-Fi; in Swarm, the Slack-style Home and chat, Markdown in messages, route rows, terminal notes and proposals drawn as on Desktop, drafts and Not sent kept per account, search, and writes sent with the phone's own sign-in. Signed without its entitlements (see 83), so this build cannot join the setup hotspot itself. Built from `feat/mobile-ios-android` at `7814f059` |
| `1.0.12 (81)` | 2026-11-04 | TestFlight. Set up Intern 3 tries the hotspot again, checks the Wi-Fi, falls back to Settings, keeps Wi-Fi passwords and says when a setup failed; a stopped agent can be resumed; in Swarm, voice messages, editing and deleting your own message, Mark unread and Remind me, link previews, adding and removing agents, project sharing and settings, and the System, Dark or Light theme. Signed without its entitlements, like 80. Built from `feat/mobile-ios-android` at `4aa17808` |
| `1.0.12 (82)` | 2026-11-05 | TestFlight. Push notifications (APNs) and fewer repeated question notices. Signed without its entitlements, so it has no push and no setup hotspot: use 83. Built from `feat/mobile-ios-android` at `0c47f4f8` |
| `1.0.12 (83)` | 2026-11-05 | TestFlight. The same code as 82, the first build signed with its entitlements: `aps-environment` (production) and the setup hotspot. 80 to 82 went up without them because the archive is unsigned and the export signs only what the app carries; `release-ios.sh` now signs them onto the archived app and checks the exported app before it uploads. Built from `feat/mobile-ios-android` at `0c47f4f8` |
| `1.0.12 (84)` | 2026-11-06 | TestFlight, uploaded from another Mac with `--build-number=84` (#3303). Whether it carries its entitlements was not checked. Built from `main` at `b8b8c8ea` |
| `1.0.12 (85)`–`(88)` | — | Uploaded outside this record: ASC refused 88 as already used on 2026-11-20. Do not reuse 85–88 on either store |
| `1.0.12 (89)` | 2026-11-20 | Submitted for App Review as 1.0.12, signed and uploaded with the Xcode account (no API key on that Mac). Change agent moves a conversation between Claude and Codex (#4496); OpenCode 2 delete and the moved-folder engine install on Linux (#4490). Built from `main` at `76871383` |
| `1.0.13 (90)` | — | Uploaded outside this record: App Store Connect refused 90 as already used on 2026-12-16. Do not reuse 90 on either store |
| `1.0.13 (91)` | 2026-12-16 | TestFlight. The phone app is **Tim**: its name and logo B on iOS and Android (#5407, #5456). Signed and uploaded with the Xcode account (no API key on this Mac); WebRTC's dSYM missing, as with 49. Built from `main` at `6c238cc7dd` |
| `1.0.13 (92)` | 2026-12-17 | TestFlight. Tim's framed icon (#5626). Signed and uploaded with the Xcode account (no API key on this Mac); WebRTC's dSYM missing, as with 49 and 91. Built from `main` at `2001bde1c1` |
| `1.0.14 (93)` | 2026-12-18 | Submitted for App Review as 1.0.14, manual release: it waits after approval until Diego and Ken release it. Same code as TestFlight 1.0.13 (92), only the version bumped; the listing's old Harness-logo screenshot removed (#5611). Built from `main` at `2001bde1c1` |
| `1.0.15 (94)` | 2026-12-18 | TestFlight only. Shared tabs on the phone (#5627); its phone side needs the new CLI on the owner's computer. Signed and uploaded with the Xcode account. Built from `main` at `6b8a8b9797` |
| `1.0.15 (95)` | 2026-12-18 | TestFlight only, no App Store submission. A tab holds up to 128 panes (#5642), released with backend v1.5.18 and Tim 1.4.82. Signed and uploaded with the Xcode account; processed `VALID`. Built from `main` at `1dc36c5c54` |
| `1.0.15 (96)` | 2026-12-20 | TestFlight only, no App Store submission. Phone voice shows the words while you speak, keeps the whole take and retries once through the second transcriber (#5723, #5727, #5734); the emailed sign-in code takes 6 digits (#5739). Signed and uploaded with the Xcode account from the MacBook; Xcode again reported the non-blocking missing WebRTC dSYM. Built from `main` at `3f2f729c55`, with `+96` set only in the release worktree |
| `1.0.15 (97)` | 2026-12-21 | TestFlight, and the build for App Review on the cancelled 1.0.14 record, as 1.0.15 with MANUAL release (the PM submits). No live words on screen while you speak, the stream kept underneath (#5803, #5805); the phone's Accounts page (#5661, #5802). Signed and uploaded with the Xcode account from the MacBook; Xcode again reported the non-blocking missing WebRTC dSYM. Built from `main` at `11ddcab0e4`, with `+97` set only in the release worktree |
| `1.0.16 (98)` | 2026-12-22 | TestFlight only, no App Store submission. The phone's Accounts page switches accounts automatically, as the Desktop does, and says how many agents are moving (#5915); Now on a waiting switch stops the turn and switches at once (#5886); a finished switch leaves no row (#5883); an empty usage read says Usage unavailable (#5821). Signed and uploaded with the Xcode account on the Mac Studio. Built from `main` at `a984f0aef7` |
| `1.0.16 (99)` | 2026-12-22 | TestFlight only, no App Store submission. The phone switches an agent to another account from its page's menu, as a pane does on the Desktop (#5919, needs CLI 0.7.83); it adds, signs in to and removes accounts as the Desktop does, with the Desktop's checked sign-in page (#5942); a new Codex agent picks its account by name, with no folders (#5958). Signed and uploaded with the Xcode account on the Mac Studio. Built from `main` at `80e8e7dc99` |
| `1.0.16 (100)` | 2026-12-24 | Uploaded, never usable: App Store Connect was still processing it after 8 hours and gave no error. The number is used. Signed and uploaded with the Xcode account on the Mac Studio. Built from `main` at `414e27c617`, with `+100` set only in the release worktree |
| `1.0.16 (101)` | 2026-12-24 | TestFlight only, no App Store submission. The same code as 100. Accounts on the phone: pause an account, and the next one goes in your order (#5904); Move all agents here, and Use asks whether running agents go too (#5820); Remove takes an account's agents back to System default and its folder leaves the lists (#5895, #5896); a second account with the same login is refused (#5899); History and Find name each agent's account (#5901, #5962); a switch that can't go on says why (#5993, #6006, #6018, #6023); Sign in on an account whose login no longer works (#6030). Signed and uploaded with the Xcode account on the Mac Studio. Built from `main` at `414e27c617`, with `+101` set only in the release worktree |
| `1.0.16 (102)` | 2026-12-24 | TestFlight only, no App Store submission. A message its agent didn't get comes back into the box with the reason (#6057, #6124); in the chat, the place you read stays, a question stands over the box and the keyboard goes at a drag, a tap or a send (#6101); typed words stay while you look at the terminal or another agent (#6133). Signed, validated and uploaded with an App Store Connect key from the MacBook; processed `VALID`. Built from `main` at `0173abd61d`, with `+102` set only in the release worktree |
| `1.0.16 (103)` | 2026-12-25 | TestFlight only, no App Store submission. A chat opened while the agent works shows Working and Stop until the turn is over (#6134); an agent's chat follows Light and Dark (#6151); a Claude Code question's card begins with the question (#6161); Background where an agent's commands still run after its turn (#6127, needs CLI 0.7.94); lists name an account only when it isn't System default (#6156); a new person's first task stands ready, and the mic listens (#6137); the app's own folder stays on its phone (#6160). Signed, validated and uploaded with an App Store Connect key from the MacBook; VALID, in internal testing 2 minutes after the upload. Built from `main` at `e59ce2dd06`, with `+103` set only in the release worktree |
| `1.0.16 (104)` | 2026-12-25 | TestFlight only, no App Store submission. Back in the app, an open chat catches up by itself, every message once and in order (#6179); a message sent while the agent works shows at once with Waiting (#6149, needs CLI 0.7.95); tools fold into one line, long messages fold, code wraps and copies, a finished command shows its check mark (#6163); a command Claude Code asks to run shows the computer's own card (#6150); a teammate's message stands on the left under its sender's name (#6168, needs CLI 0.7.95); an answer that can't be drawn shows its plain words (#6174); each agent in a list shows its engine's mark (#6164); a computer that doesn't answer is "X is offline." (#6188). Processed `VALID` at 06:21Z. Built from `main` at `e08b01709a` |
| `1.0.16 (105)` | 2026-12-26 | TestFlight; meant for the App Store as 1.0.16. The phone posts no notices of its own (#6195); a removed device's band stays until it is seen (#6200); Failed reads as on the Desktop (#6170, needs the computer's half); a link through TURN outlives its credential (#6191); Claude Code's text stays whole after the keyboard or a scroll (#6203); in the sample a tap on the box raises the keyboard (#6226), and it offers no chat until it has one (#6230). App Privacy: voice. On TestFlight at 07:35 VN (00:35Z), sent by the PM. Built from `main` at `3b8239be0f` |
| `1.0.17 (106)` | 2026-12-26 | TestFlight, group Dev, from 01:36Z (08:36 VN); submitted for App Review at 02:27Z, in review. A picture picked in the chat shows in the message box at once, and Send waits for it (#6162); the sample's chats open with their turns (#6230); the question card shows a plain permission's answers at once (#6249), and an answer of two rows, a question with boxes and one the phone can't read show their words (#6254); Claude Code 2.1.358's folder trust question is told as Needs you (#6250); Codex: answering the first of several questions from a device sends the others too (#6262); the chat leaves the computer's terminal alone (#6210), in use only with a later build that reads the computer's `watchingChat`. Built from `main` at `56e80e56b7` |
| `1.0.18 (107)` | 2026-12-26 | TestFlight, group Dev: uploaded at 14:31Z, valid and in testing from 14:33Z (21:33 VN). The chat's model chip and the Model sheet name the model's version and effort as the Desktop does, "Opus 5.6 · High", never Auto; the engine's word stays where the model doesn't say it, and a change shows at once with the chat open (#6271, needs CLI 0.7.99); an old account reading says its reset, never its age, and a Limited card says the week's figure and reset (#6267); a card's answer is taken when its choices changed meanwhile under the same card; the phone reads a dialog's answers only where all of them are drawn (#6258). Built from `main` at `de22fbd267` |
| `1.0.18 (108)` | 2026-12-27 | TestFlight, group Dev: uploaded at 17:52Z, valid and in testing from 17:54Z (00:54 VN, 27 Dec). Nothing shows over the app about the account's devices: Your devices and its History say it, each History row naming who removed the device (#6276, #6280); an open phone menu never moves its rows (#6277); an answer goes only to the dialog it was given to. Built from `main` at `156e0ec31a` |
| `1.0.18 (109)` | 2026-12-28 | TestFlight, group Dev: uploaded at 01:17Z (08:17 VN), valid. Usage is one Accounts row in Settings, and every way into Accounts opens at its computer and account, its sheet showing the limits first (#6278); History also names the device that told of a removal (#6280); a computer's page says that it was set up again, taken out of the account or one too many for its list, and an open page of a computer taken out closes (#6282, #6283, #6284); what the phone types into an agent's box is told apart from what a person types there (#6217, #6252, needs CLI 0.8.2); a voice take that fails to send is tried again by itself (#6297); Export logs under About in Settings (#6301). Built from `main` at `8882b3ddd2` |
| `1.0.18 (110)` | 2026-12-28 | TestFlight, group Dev: uploaded at 02:43Z (09:43 VN), valid. A voice stream lost while you speak opens again from the last confirmed word (#6299, needs backend 1.5.41); removing a device nobody has answered for yet says "Not confirmed yet", not that it failed, until the list settles it (#6322, needs CLI 0.8.3); the phone and the computer keep the same list by the same rules; Unlock's words are whole at the largest text on a narrow phone. Built from `main` at `d9900d806b` |
| `1.0.18 (111)` | 2026-12-28 | TestFlight, group Dev: uploaded at 04:58Z (11:58 VN), valid. Account is in the menu of your own Claude Code and Codex agents from its first opening, with one account too, and its value fills in when it comes (#6347); the unlock page's password hint reads whole at the largest text. Built from `main` at `a3279fcf5d` |
| `1.0.18 (112)` | 2026-12-29 | TestFlight, group Dev: uploaded at 10:02Z (17:02 VN), valid. No password of another computer is asked for: its page says why it can't be opened and what to do, and taking one off the account is one question (#6350, needs CLI 0.8.5); a picture or file the agent's new conversation lacks stays in the box and goes in again at the next Send, and none goes in while the agent asks (#6162); a key typed just as the link to a computer is renewed is no longer lost (#6191); a file's path stands apart from the words sent with it; in Your devices, Remove takes that key alone, and the computer stays; a computer that needs a new sign-in names the one step that opens it, where there is one. Built from `main` at `ae7c553a36` |
| `1.0.18 (113)` | — | TestFlight, group Dev. A device you removed stays removed; one linked again on another of your devices shows as New, with "It's mine" and Remove (#6427); a computer removed and set up again says it doesn't know this phone yet, and is linked by a scan of its code; Remove of the unused apps says how many failed and how many aren't confirmed yet; an agent on none of the accounts is switched from its page, or the reason is said (#6416) |

`pubspec.yaml` is at `1.0.18+113`, the build after 112: **bump the `+N` past 113 once 113 is uploaded.**
Do not upload 112 or anything below it again; 90 was used outside this record. Check App Store Connect
before uploading if another release has happened meanwhile.

### Why the app is iPhone-only

`TARGETED_DEVICE_FAMILY = 1`. It was `"1,2"` — Flutter's default — and App Store Connect answers a
universal binary by requiring a 13-inch iPad screenshot set on top of the iPhone one, which is what
blocked *Add for Review*.

⚠️ The iPad LAYOUT still exists and is still reached by the shortest-side breakpoint in
`lib/phone/phone_layout.dart` ("an iPad keeps the rail beside its terminals"). Nothing about it was
deleted; it simply is not shipped to iPad any more. Putting iPad back is one line here plus a 13-inch
screenshot set — and a new build, since the requirement follows the BUILD selected on the version,
not the app record.

Uploading is not submitting. Processing takes 5–30 minutes, then the build becomes selectable in the
version's **Build** section.

## Metadata — what goes in each field

Fill these on *Distribution ▸ iOS App 1.0.0*. Apple will not accept the version while Description,
Privacy Policy URL, App Privacy, age rating or pricing are blank.

**Name** (30 max)

```
TIM — Tmux IMproved
```

**Subtitle** (30 max)

```
Manage AI agents from anywhere
```

**Promotional Text** (170 max — editable later without a new build)

```
Attach to the coding agents already running on your machines. Same panes, same scrollback, end-to-end encrypted — now from your phone.
```

**Description**

```
At the beach. In a taxi. Away from your desk. Your agents keep working—and you can check progress, answer questions, and give them their next task, right from your phone.
```

**Keywords** (100 max, commas, no spaces)

```
terminal,tmux,ssh,claude,codex,cursor,coding,agent,developer,remote,shell,devops,pair,session
```

**URLs**

| Field | Value |
| --- | --- |
| Support URL | `https://www.autonomous.ai/harness` |
| Marketing URL | `https://www.autonomous.ai/harness` |
| Privacy Policy URL | `https://www.autonomous.ai/privacy` — the address every Harness listing names, and the one Settings ▸ About ▸ Privacy Policy opens (`lib/phone/privacy_policy.dart`) |

**What's New** — leave empty for 1.0.0; it is only shown for updates.

## App Privacy

Answer these from what the code actually does, not from habit. The table is what App Store Connect says. A change that
makes the app or its backend collect something new changes both.

| Data type | Collected | Linked to the user | Purpose |
| --- | --- | --- | --- |
| Contact Info ▸ Name | Yes | Yes | App Functionality: from the Google or Apple sign-in |
| Contact Info ▸ Email Address | Yes | Yes | App Functionality |
| Location ▸ Coarse Location | Yes | Yes | Analytics: the country, from the network (`backend/src/lib/clientGeo.ts`) |
| User Content ▸ Audio Data | Yes | Yes | App Functionality: what is said into the mic is turned into the message for the agent; no sound is kept |
| User Content ▸ Other User Content | Yes | Yes | App Functionality: the names of tabs, agents and computers |
| Identifiers ▸ User ID | Yes | Yes | App Functionality |
| Identifiers ▸ Device ID | Yes | Yes | App Functionality: the phone's public key and name identify an authorized app in the account device log (`lib/viewer/device_log_sync.dart`) |
| Usage Data ▸ Product Interaction | Yes | Yes | Analytics |
| Usage Data ▸ Other Usage Data | Yes | Yes | App Functionality: seconds of voice used each day, by account, for the daily voice limit, kept 35 days |
| Diagnostics ▸ Other Diagnostic Data | Yes | No | Analytics: counts of failures, totals only |

**Not collected:** Precise Location, Photos or Videos, Emails or Text Messages, Contacts, Purchases, Browsing or Search
History, Crash Data, Advertising Data. Crash records stay on the phone, in `errors.log` and the app's log
(`lib/core/crash_log.dart`); they leave it only in a file the person shares with Settings ▸ About ▸ Export logs.

**Usage counts.** The phone sends fixed counters to Autonomous's backend (`lib/measurement/`, `/api/product-usage/`),
under Settings ▸ Privacy ▸ Share product usage data, which a person can turn off. See what's shared, there, lists them
(`lib/phone/privacy_shared_fields.dart`). The app registers no push token and posts no notifications of its own.

**Voice.** Only a take the person records with the mic is sent, as audio, over TLS with the account's sign-in, to
Autonomous's backend, which passes it to a speech service and hands back the words. There are two: Deepgram, and
ElevenLabs through OpenRouter when Deepgram gives no words or no answer (`backend/src/routes/voice.ts`,
`backend/src/lib/fallbackStt.ts`). Both get the audio and its language, never the account. Each request asks them not to
train on it and to keep it no longer than the request needs (`mip_opt_out` at Deepgram, `zdr` and `data_collection:
deny` at OpenRouter). The backend holds the audio in memory while it is written down and stores neither it nor the
words; its log has the account, the length and the language. Apple counts data as collected only when it can be read
for longer than the request needs, so the Audio Data row is the careful answer, not a sign that recordings are kept. The
words then go to the person's own computer as any message does. The phone sends voice to two routes only,
`/api/voice-stream-ws` while it is spoken and `/api/voice/stt` for the whole take (`lib/phone/voice_stream.dart`,
`lib/api/api_client.dart`).

**Tracking: No.** Nothing here follows a person across other companies' apps or goes to a data
broker, so the app needs no App Tracking Transparency prompt.

Terminal contents are deliberately outside all of this. `ProductMeasurement` takes fixed counters only, never message
text, prompts, terminal output, file contents or paths. Terminal text, messages to agents, pictures and files go end to
end encrypted to the person's own computer.

## App Review notes — the part that gets 1.0 rejected

A reviewer opens this app, signs in, and sees **no machines**, because they have none running the
CLI. That reads as a broken or incomplete app (Guideline 2.1) and it is the single most likely reason
this version comes back. So:

1. Create a demo account and put it in **App Review Information ▸ Sign-In Required**.
2. Leave a real machine online, paired to that account, for the length of the review — a reviewer who
   can attach to a live agent cannot mistake the app for an empty shell.
3. Paste notes along these lines:

```
Harness is a companion app for developer agents running on the user's own computers.

Demo account: <email> / <password>
A Mac paired to this account is kept online for the review, so the Agents tab will list live
sessions. Tap one to attach to its terminal, read the output and type into it.

The app does not run any agent itself: it attaches over an end-to-end encrypted channel to sessions
owned by the user's own machine, which is why an account with no paired machine shows an empty list.

The camera permission is used only when sending a photo into a session (Agents ▸ a session ▸ the
image button).

The microphone permission is used only for voice input: the mic button under a session's terminal
records what is said, and it is transcribed into the message sent to that session (a session ▸ the
mic at the bottom right).
```

## Submitting

An upload is not a submission. Submit only a build that is meant to go live: an approved version that waits for its
release blocks the next one, and only **Developer Reject** on the website frees its record.

### Before

- The build went through TestFlight and was used on a real iPhone, with the checks its issues ask for.
- It was put over the build the store has now, not only over the last TestFlight one: people come from the store's.
- What the review notes promise works, step by step, until Apple has answered: the demo account under **App Review
  Information** signs in, and whatever the notes say a reviewer will find is there. A computer the notes promise holds
  nothing of anybody's: a reviewer can type into what they open.
- The review notes and the pictures still fit the app.
- The standing review notes: `notes.txt` takes their place and no run saves them, so copy them on the website first if
  you want them kept.
- [App Privacy](#app-privacy) still fits. It can't be read by the API: a person signed in on the website compares it with
  the table there whenever a build sends something new, or sends it to a new service.
- The export answer needs no hand: `ITSAppUsesNonExemptEncryption` in `Info.plist` gives it (see
  [the open risk](#open-risk--export-compliance)).

### The steps

`mobile/scripts/submit-ios.ts` does them in a fixed order, each read back from the store before the
next: the countries checked against the file, the build, nothing else in flight, the store's state
saved to `~/.appstoreconnect/saved/<version>-<UTC time>/`, the version record, its release choice, its
build, the texts, the pictures, the review notes, everything read again and, with `--submit`, the
submission. The first refusal stops the run and names its step; nothing is cancelled or released, and
a run can be repeated. The demo sign-in is only read: set it in **App Review Information** first.
`--key` takes the path to the key's `.p8` (mode 600); its two ids come as for the upload
([where it lives](#where-the-credentials-live-and-why-not-here)). Age rating, prices and **App Privacy**
stay on the website.

```
node mobile/scripts/submit-ios.ts --version 1.0.16 --build 106 --countries <file> --key <.p8> \
  --texts <folder> --pictures <folder> --dry-run
```

What it takes:

- **Countries file**: one row per territory, `<code> <true|false>` (on sale or not), with every territory the website
  lists under **Pricing and Availability** (175 today), by the three-letter code the store gives it; blank and `#`
  lines are skipped. A row that differs from the store stops the run and is named, so the first dry run shows what
  to fix.
- **Texts folder**, UTF-8: `description.txt`, `keywords.txt`, `promotional.txt`, `whats-new.txt`, `notes.txt`. A
  file left out keeps its text; an empty file, another name or a text longer than Apple takes (description and What's
  New 4,000 characters, promotional text 170, keywords 100 bytes, notes 4,000 bytes) is refused before the store is
  asked. Every version after the first needs What's New.
- **Pictures folder**: `APP_IPHONE_67/` (1290 x 2796) and `APP_IPHONE_61/` (1179 x 2556), PNGs with no transparency,
  at most ten each, in name order (2 before 10). They take the place of every set on the version.

1. **Dry run**: the command above reads the store only, saves its state on this computer and says what each
   step would do. Read every line:
   - `1 countries`: whether later countries stay on is as wanted.
   - `2 build`: the number, and that the export answer is on the build.
   - `live version's demo sign-in`: name and password set, yes or no, on the version on sale. Before the new
     record exists this is the only sign of them: `password set no` here gives no `would stop`, but the run would
     stop at `5 record` if the new record has none.
   - `4 saved`: where the copy went. A dry run that stops at `4 save` saved nothing usable: run it again.
   - `5 record`: which record is made, renamed or filled, and that its demo sign-in is set.
   - `8 texts`: each new text beside the one that stands; `no file, stays` for one left as it is.
   - `9 pictures`: each set's order, what is uploaded and removed, and any set that would go.
   - Each `would stop` line: fix it first. A dry run that has one ends with `stopped`.
2. **The run**: the same without `--dry-run`. It ends on one line (version, build, release choice,
   countries and pictures by count) and stops there. Look at the version on the website, then run the same
   again: it should write nothing.
3. **Submit**: the same with `--submit`, once that line is right. The version reads **Waiting for
   Review**.

A run that stops at `11 submission` saying it may have been submitted: look at the version on the website before
anything else. **Waiting for Review** or later means it went; otherwise run the same again.

Going back: each run saves a new folder, so the oldest one for the version holds the store as it was before the
first run. Put the texts, the release choice and the pictures back from it by hand on the website.

The release choice is **Manual** unless `--release-when-approved` is in that run: add it only with the
owners' word for that version. Approved is not released: a Manual version waits in **Pending Developer
Release** on a button of yours, forever if you let it.

`node mobile/scripts/submit-ios.ts --help` lists what each folder holds.

### After

- Taking it back, on the website: on the version's page, **remove this version from review** in the message at the
  top, or under **App Review**, the submission, **Cancel Submission**. Apple allows it while the version is Waiting for
  Export Compliance, Waiting for Review, In Review, Pending Developer Release or Pending Apple Release; it then reads
  Developer Rejected.
- Manual: an approved version reads **Pending Developer Release** and waits, forever if you let it, for
  **Release This Version** on its page.
- Write the submission, and later the day it went live, into the build's row under [Already uploaded](#already-uploaded).
- The key, its two ids, the demo sign-in and Apple's answers with them in stay out of logs, issues and messages.

## Open risk — export compliance

`ios/Runner/Info.plist` declares `ITSAppUsesNonExemptEncryption = false`, which auto-answers the
export question and is right only for an app whose encryption is the OS's own HTTPS. This app
terminates its own end-to-end encryption (X25519, ChaCha20-Poly1305, a CPace PAKE — `lib/e2ee/`), so
that answer is very likely wrong. Settle it with whoever owns export compliance before submitting: a
wrong answer is not a build failure, it is review asking a question and the version standing still
until someone answers it.

## Android — Google Play

The Play app is **TIM — Tmux IMproved**, package **`ai.autonomous.harness.android`**. ⚠️ That id is permanent
from the first upload on: Play keys the app on it and there is no renaming it afterwards.

### Build

```bash
bash mobile/scripts/release-android.sh   # -> build/app/outputs/bundle/release/app-release.aab
```

It builds and checks the bundle is signed with the upload key; it does not upload. Play takes the
`.aab` by hand: Play Console ▸ TIM — Tmux IMproved ▸ *Test and release* ▸ a track ▸ **Create new release**.

The versionCode is the same `+N` as the iOS build number. Each store keeps its own count, so one `+N`
can go to both — but Play refuses a versionCode it has seen, exactly as App Store Connect does, so the
`+N` is bumped after an upload to either store.

### The upload key

```
~/.android-release/harness-upload.jks          the upload key (PKCS12, alias `upload`)   (chmod 600)
~/.android-release/harness-upload.properties   its path and passwords                    (chmod 600)
```

Outside this public repo for the same reason the App Store Connect key is. `android/app/build.gradle.kts`
reads the `.properties` (or `HARNESS_ANDROID_SIGNING`, for CI); without it a release build signs with
the debug key so `flutter run --release` still works anywhere, and the script refuses to build.

**Play App Signing** holds the real app signing key — accept Google's generated key when the first
release asks. This one only proves an upload came from us, so a lost one is recoverable (Play Console
▸ *App integrity* ▸ request an upload key reset), but that takes days. **Back both files up to the
team's password manager.**

### First release — once

1. **Create app** (Play Console ▸ *Create app*): name `TIM — Tmux IMproved`, default language, *App*, *Free*.
2. **App content** — Play will not publish anything to production while one of these is open:
   - *Privacy policy*: required (the app asks for the camera and microphone). Same URL as iOS:
     `https://www.autonomous.ai/privacy`.
   - *App access*: sign-in is required → give the demo account from the iOS review notes, and keep a
     machine paired to it online, for the same reason as [App Review notes](#app-review-notes--the-part-that-gets-10-rejected).
   - *Ads*: no. *Content rating*: fill the questionnaire (a utility, no user-generated content shown
     to others). *Target audience*: 18+.
   - *Data safety*: the [App Privacy](#app-privacy) table above, restated — name, email address and user ID (app
     functionality), approximate location (the country: analytics), app interactions (analytics), other user-generated
     content (the names of tabs, agents and computers: app functionality), device or other IDs (the phone's public key
     and name: app functionality), diagnostics (counts of failures: analytics); all encrypted in transit; no data shared
     with third parties; crash records stay on the phone.
     Plus Audio ▸ Voice or sound recordings (app functionality), processed ephemerally: the backend
     stores neither the audio nor its words (**Voice**, under the table). Pictures and files sent to an
     agent are not collected: they go end to end to the user's own machine, where we cannot read them.
3. **Store listing**: the same as the App Store's ([Metadata](#metadata--what-goes-in-each-field)): its name, its
   subtitle as the short description (80 max), its description as the full one (4000 max). Plus the 512×512 icon and
   the 1024×500 feature graphic in `store/google-play/`, which `scripts/build_play_graphics.py` draws, and at least
   two phone screenshots.
4. **Internal testing** first: *Create new release* ▸ upload the `.aab` ▸ add testers by email ▸ share
   the opt-in link. Live for testers within minutes, no review.
5. **Production**: *Create new release* ▸ same `.aab` (or *Promote release*) ▸ **Send for review**.
   A new app's first review takes days, not hours.

⚠️ A **personal** developer account created after November 2023 must first run a *closed* test with
at least 12 opted-in testers for 14 days before it can even apply for production. An organization
account (Autonomous Inc.) is exempt — check which kind the account is before planning a date.

### Already built

| versionCode | When | Where it went |
| --- | --- | --- |
| `16` (1.0.0) | 2026-09-18 | Internal testing — the first Play upload |
| `41` (1.0.0) | 2026-09-24 | Built for resubmission after Play rejected the build under the broken-functionality policy (its browser sign-in redirected to `127.0.0.1`, which timed out on the reviewer's device). Signs in with an emailed code instead; also carries the notices and tab marks of iOS 39–40 |
| `53` (1.0.1) | 2026-10-01 | Internal testing. Same code as iOS 1.0.1 (52): faster launch, QR sign-in for desktop/web/CLI (#519), tab and Find polish. First Play build from the second Mac, with the upload key copied from the first (`storeFile` rewritten to this Mac's path) |
| `60` (1.0.1) | 2026-10-07 | Internal testing. Same code as iOS 1.0.1 (60): Google/Apple sign-in, faster launch, terminal typing, paste and scroll fixes, renaming computers and profiles, the hardened onboarding |
| `62` (1.0.2) | 2026-10-09 | Internal testing. Same code as iOS 1.0.2 (62), built with the pubspec briefly set back to `+62` so the two stores match: one-button Connect your computer onboarding, asleep computers shown with a refresh button, the terminal back first on reconnect, question key hints, swipe left for Computers, New Harness in Find |
| `64` (1.0.3) | 2026-10-13 | Built, same code as iOS 1.0.3 (64), with the pubspec briefly set back to `+64`; whether it was uploaded to Play is not recorded, so treat 64 as used |
| `65` (1.0.3) | 2026-10-13 | Internal testing. Same code as iOS 1.0.3 (65): the new phone onboarding, Settings ▸ Connectors, a harness's sign-in page opened on the phone, refresh on Computers. Production, published 2026-10-13 |
| `66` (1.0.4) | 2026-10-14 | Production, sent for review 2026-10-14. iOS 1.0.4 (66)'s code plus `51ee54c3` (a copy of the agent memo sorted in `terminal_page.dart`), which landed between the two builds |
| `67` (1.0.5) | 2026-10-15 | Built, same code as iOS 1.0.5 (67), with the pubspec briefly set back to `+67`; uploaded by hand, the track it went to is not recorded |
| `68` (1.0.6) | 2026-10-16 | Built, same code as iOS 1.0.6 (68); to be uploaded by hand |
| `70` (1.0.7) | 2026-10-19 | Production, sent for review. Same code as iOS 1.0.7 (70): desktop's harness actions (clone, fork, change agent, delete), files in the New form and from the key bar, find in terminal, hardware-keyboard paste, panes that recover after their stream dies |
| `71` (1.0.8) | 2026-10-20 | Built by another session, same code as iOS 1.0.8 (71); uploaded by hand to Production (reported by the release owner on 2026-10-21) |
| `72` (1.0.9) | 2026-10-21 | Built, same code as iOS 1.0.9 (72); uploaded by hand, the track it went to is not recorded |
| `73` (1.0.10) | 2026-10-23 | Built, same code as iOS 1.0.10 (73); to be uploaded by hand |
| `74` (1.0.11) | 2026-10-26 | Built at a pulled-back pubspec number, same `mobile/` code as iOS 1.0.11 (74); whether it was uploaded is not recorded, so do not reuse 74 |
| `75` (1.0.12) | 2026-10-30 | Built, same code as iOS 1.0.12 (75); to be uploaded by hand |
| `78` (1.0.12) | 2026-11-02 | Built, same code as iOS 1.0.12 (78); to be uploaded by hand |
| `79` (1.0.12) | 2026-11-03 | Built, same code as iOS 1.0.12 (79), from `e8620dbe`; to be uploaded by hand |
| `86` (1.0.12) | 2026-11-11 | Production, uploaded outside this record (seen in Play Console on 2026-11-20) |
| `89` (1.0.12) | 2026-11-20 | Production, sent for review. Same code as iOS 1.0.12 (89). Play warned that `ACCESS_WIFI_STATE` made `android.hardware.wifi` required; ignored for 89, declared optional from 90 on |
| `111` (1.0.18) | 2026-12-29 | Production, all users. Same code as iOS 1.0.18 (111), a3279fcf5d |
