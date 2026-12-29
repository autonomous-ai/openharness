# Releasing the routes API

We release from `main` about every two weeks. The quarter's release manager does it from their own machine: Odile
Marchetti for Q4 2026, Tomás Reyes from January.

1. **Version.** Bump `version` in `package.json` and `info.version` in `openapi.json` (a test checks they match).
   Semver: a new endpoint or field is a minor, a fix is a patch.
2. **Changelog.** Turn the "Unreleased" section of `CHANGELOG.md` into the release, `## 3.2.0 (2026-12-04)` with the
   day's date, and start a new empty "Unreleased" above it.
3. **API reference.** Every endpoint in the release is in `openapi.json`; `npm run docs` writes
   `docs/api-reference.md` from it. The driver app's client is built from the reference.
4. **Tests.** `npm test`.
5. **Build.** `npm run build` writes `dist/`, the code the platform runs, with a `.js.map` beside each file.
6. **Source maps.** Upload this build's maps to Stackmorrow under the release, so its errors show our source:

   ```sh
   stackmorrow sourcemaps upload dist --release 3.2.0
   stackmorrow releases show 3.2.0     # lists the maps once they are in
   ```

   Since the access review in October (SEC-114), CI holds no Stackmorrow auth token: the old one was revoked, and
   org auth tokens are made only by Stackmorrow org owners. The release manager uploads the maps by
   hand, signed in with `stackmorrow login` (Fennelbight single sign-on and your security key). The DSN in `.env`
   only sends events and cannot upload.
7. **Ship.** Open the release pull request. When it is merged, tag `v3.2.0`; the platform deploys the tag.

If the maps of a release are missing, its stack traces show `dist/` lines only. Upload them as soon as you can: they
apply to events already received.
