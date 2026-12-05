# Releasing the Android app

Every release goes the same way. The current one has its own page, `docs/release-<version>.md`, with what is open.

1. **Build.** Bump `versionCode` and `versionName` in `app/build.gradle.kts` (4.12.0 is 41200). CI builds the signed
   bundle and uploads it to Storecairn's **internal** track, where our 14 testers get it.
2. **QA.** The QA pass runs on the internal build: booking, payment, tickets offline, the gangway scan, the About
   screen. QA signs off on the release page.
3. **Store text.** Release notes go in `metadata/android/en-US/changelogs/<versionCode>.txt` (500 characters at most;
   `npm run notes:check`) and onto the production draft with `storecairn release notes`. A release needs notes;
   they can be edited in the console after release too.
4. **Rollout.** Set the production draft's starting share with `storecairn release rollout`. We raise it by hand in
   the console as the crash rate holds: 10 or 25, then 50, then 100.
5. **Flags.** Anything the release turns on remotely (Storecairn's remote flags) is set with `storecairn flags set`.
   A flag can be switched any time, with no new build.
6. **Promote.** `storecairn release promote <version> --track production`. Only with the release owner's go, named on
   the release page. A production release cannot be pulled back from phones that updated: a bad one is fixed by a
   newer build (4.12.1), and halting a rollout only stops it reaching more phones.

Steps 3 to 5 can be done, and redone, before the go. Step 6 waits for it.
