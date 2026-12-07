# Ferry for Android

The Sorrel Quay ferry app (`com.sorrelquay.ferry`): book a crossing, keep the ticket on the phone, walk on at the
gangway. Web booking is https://book.sorrelquay.com; the iOS app has its own repo.

## Build

Android Studio, or from a shell with the Android SDK:

```sh
./gradlew assembleRelease
```

The wrapper and the signing keys are not in this repo: the CI box builds and signs every release and uploads it to
Storecairn's internal track.

## Layout

- `app/src/main/java/com/sorrelquay/ferry/`: the app (Kotlin, Compose)
- `app/src/main/res/values/strings.xml`: every string the app shows, English
- `metadata/android/<lang>/`: the store listing and each build's release notes (`changelogs/<versionCode>.txt`)
- `scripts/`: release helpers, run by npm (`npm run notes:check`, `npm test`); no dependencies
- `docs/`: how we release ([docs/releasing.md](docs/releasing.md)), the current release's notes, and our copy of
  Storecairn's docs

## Store

The app is distributed through Storecairn: https://console.storecairn.dev/apps/com.sorrelquay.ferry. The `storecairn`
CLI is on the release machines and signs in with `STORECAIRN_API_KEY` from `.env` (1Password, "Storecairn publishing
key").

```sh
storecairn release status
storecairn flags list
```

Storecairn docs: https://docs.storecairn.dev · Status: https://status.storecairn.dev
