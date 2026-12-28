# Windows code signing

Windows files the Desktop, CLI and Harness Device releases publish are Authenticode-signed through
[Azure Artifact Signing](https://learn.microsoft.com/azure/artifact-signing/) (formerly Trusted Signing), as
**AUTONOMOUS INC.** Signing removes the SmartScreen "Windows protected your PC" prompt from a signed publisher's
installer as reputation builds, lets Smart App Control run the app, and gives antivirus a publisher to trust.

For Desktop and the CLI, signing is off until the repository variable `WINDOWS_SIGNING` is `required`. Until then
their signing jobs are skipped and Windows ships unsigned, exactly as before this change. Harness Device always
signs.

## What is signed

| Release | Job | Files |
| --- | --- | --- |
| Desktop (`release-desktop.yml`) | `sign-windows` | every `.exe` and `.dll` in `Harness-windows-x64.zip` and `Harness-windows-arm64.zip` (`Harness.exe`, `harness-desktop.exe`, `harness_pipe_io.dll`, Flutter's and the plugins' DLLs), then `app/<version>/harness-desktop.cat`, a catalog of every file in the version folder, and `Tim-install.exe` when the release makes a new one |
| CLI (`release.yml`) | `pty-sign` | `harness-pty.exe`, `harness-launch.exe`, `harness.exe`, `harness-serial.exe` for x64 and arm64 |
| Harness Device (`release-device.yml`) | `sign-windows` | `harness-device.exe` for x64 and arm64. Then, inside each bundle through Tauri's sign command (`device-app/scripts/windows-sign.ps1`), NSIS's five plugin DLLs, the `LangDLL.dll` only the uninstaller carries (Tauri signs the five; the script adds it), the uninstaller NSIS writes and each `Harness-Device-windows-<arch>-setup.exe`. Always on: it does not wait for `WINDOWS_SIGNING`, since Smart App Control blocks an unsigned program |

A file that already carries a valid signature keeps it: Microsoft's `conpty.dll` and `OpenConsole.exe` are not
re-signed. A file whose signature is broken fails the job.

## How it works

```
build-windows (x64)   ─┐                            ┌─> upload-windows ─> publish
build-windows (arm64) ─┴─> sign-windows (x64 only) ─┘
pty-build (x64, arm64) ──> pty-sign (x64 only) ──────> windows-staging
device tauri-cli-windows, build-windows (x64, arm64) ──> sign-windows (x64 only) ──> check-windows ──> publish
```

- **One x64 job per release.** The Artifact Signing action does not run on Windows Arm runners. Authenticode signing
  does not depend on the CPU, so the x64 job signs the arm64 files too.
- **`.github/actions/windows-signing`** does the work:
  1. List every `.exe` and `.dll` without a signature.
  2. Sign in to Azure with the job's GitHub OIDC token (`azure/login@v3`). There is no client secret.
  3. Sign with `azure/artifact-signing-action@v2`, using SHA-256 and an RFC 3161 timestamp from
     `timestamp.acs.microsoft.com`. Artifact Signing certificates last about three days, so the timestamp is what
     keeps a signature valid after that.
  4. Verify every `.exe` and `.dll` with `Get-AuthenticodeSignature`. Each needs status Valid and a timestamp, and
     each one we signed must name `WINDOWS_SIGNING_PUBLISHER`. The check uses the publisher name, not a thumbprint,
     because the certificate changes every few days.
- **The Desktop catalog.** `data/app.so` (the Dart code), `icudtl.dat` and `flutter_assets/` cannot carry an
  Authenticode signature, so after the programs are signed `New-FileCatalog -CatalogVersion 2.0` lists every file of
  `app/<version>/` by hash in `harness-desktop.cat`, a second pass of the action signs it, and `Test-FileCatalog` must
  say Valid. The updater refuses a version folder without it (`desktop/lib/update/update_signature.dart`).
- **Desktop zips are opened, signed and written again** with the entries `package-windows.ps1` writes, under the same
  artifact names (`overwrite: true`), so `check-windows-zip.py` sees the shape it always has. The manifest's sha256 is
  the hash of the signed bytes.
- **Each job that signs or publishes takes only the files an earlier job recorded**, in all three releases.
  `build-windows` gives each file's sha256 as an output, one name per architecture, and `sign-windows`
  compares before it opens or signs a file. Desktop's `sign-windows` then gives each signed file's as its output
  `signed`, a kept `Tim-install.exe`'s comes from `windows-installer`, and other bytes stop the upload before any file,
  and `publish` before the manifest. In the CLI's, `pty-build` records the terminal host's files, `pty-sign` compares
  them, with nothing beside them, and records the signed ones, and `windows-staging` compares those before it signs in
  to upload. In a job output of the three releases a dot follows each character of a sum: GitHub
  may drop an output that contains a masked value. A sum that is missing or differs stops the job that reads it. Then
  Harness Device re-runs jobs in the same run; Desktop and the CLI start a new run, a release as the next version.
- **`Tim-install.exe` is signed once and kept.** Windows gives each file a reputation of its own, so a release publishes
  the last signed one again until its program or our publisher changes. `windows-installer` first checks its sha256,
  its signature and its timestamp, and a file that does not hold stops the release. A kept file is not signed again.
  When a new one is made, and how to ask for it:
  [desktop/RELEASE.md](../desktop/RELEASE.md#one-tim-installexe-over-releases).
- **Gate.** `upload-windows` and `windows-staging` accept a skipped signing job only while `WINDOWS_SIGNING` is not
  `required`. Once it is, a failed or skipped signature stops the Windows publish. Nothing falls back to unsigned.
- **Candidate reuse.** While signing is required, `desktop-release-candidate.py` refuses a prepared candidate without
  a successful `sign-windows` job. A candidate built before signing was turned on is rebuilt, not shipped unsigned.
- **PR CI is unchanged.** Signing runs only in the release workflows.

## Only signed terminal hosts reach a computer

Signing a build is not enough: what a computer installs is whatever the production manifest names. From 2026-11-04
(signing on) to 2026-11-09 11:31 UTC, production still named the unsigned terminal host 0.4.31, because the host
reaches production only when someone promotes it. On a Windows 11 computer with Smart App Control on, the blocked
`harness-launch.exe` left Harness unable to start, and so unable to update itself; a customer reported Code Integrity
event 3077. Three checks now refuse an unsigned host, each with Windows' own check (`Get-AuthenticodeSignature`
Valid, by AUTONOMOUS INC., and by Microsoft Corporation for `conpty.dll` and `OpenConsole.exe`):

| Where | What refuses | Before it |
| --- | --- | --- |
| Promotion (`release.yml`) | `pty-signatures`, a Windows job running `cli/scripts/windows-ci/check-pty-signatures.ps1` on the staging zips; `promote-pty-payload.sh` then promotes only the zips it names (`PTY_SIGNED_ZIPS`, `<key>=<sha256>`, a dot after each character of a sum) | production names it |
| Install (`install.ps1`) | `Assert-HarnessPtySigned`, on the unpacked host and on a version folder already there | `current-pty` and `bin\` move |
| Update (`ptyUpdate.ts`) | `preparePtyPayload` with `ptySignatures.ts` (PowerShell, hidden), a refusal the updater backs off from | any of its files runs (the canary) |

A computer stuck on an unsigned host recovers by running the installer again: nothing of ours can run there to
update it.

**Developer builds.** A local or CI build is unsigned. `HARNESS_ALLOW_UNSIGNED=1` in the environment lets
`install.ps1` and the updater take it, with a warning from the installer: the Windows workflow's install job sets it,
and so must a test computer that installs a branch build (the VM end to end's fake CDN, docs/testing/windows-cli-e2e.md).
The promotion check ignores it.

A maintainer who promotes from a laptop runs the check on Windows first and passes what it printed after
`PTY_SIGNED_ZIPS=`, dots included:

```
powershell -NoProfile -ExecutionPolicy Bypass -File cli\scripts\windows-ci\check-pty-signatures.ps1 -Version <version>
PTY_SIGNED_ZIPS='<what it printed>' bash cli/scripts/promote-pty-payload.sh <version>
```

## Setup

### 1. Azure (owner, once)

Identity validation is done: **AUTONOMOUS INC.**, Public Trust, United States, valid until 29 January 2029. Renew
it before then in the portal (Artifact Signing account → Identity validations → Renew).

The remaining steps wait for the organisation's permission grant:

1. **Artifact Signing account.** Create one in the subscription and note its name and region. The endpoint is
   regional, e.g. `https://eus.codesigning.azure.net/` for East US.
2. **Certificate profile.** In the account, create a **Public Trust** profile from the AUTONOMOUS INC. identity
   validation. Note its name.
3. **App registration.** In Microsoft Entra ID → App registrations, create e.g. `openharness-windows-signing`. Note
   its client ID and the tenant ID. Do not create a client secret.
4. **Federated credential.** On that app → Certificates & secrets → Federated credentials → Add:
   - scenario: GitHub Actions deploying Azure resources
   - organization and repository: this repository
   - scenario: **Other issuer**, issuer `https://token.actions.githubusercontent.com`, audience
     `api://AzureADTokenExchange`
   - subject: **`repo:autonomous-ai@98006261/openharness@1322671404:environment:release`**

   This repository uses GitHub's immutable OIDC subject (`gh api repos/autonomous-ai/openharness/actions/oidc/customization/sub`
   shows `use_immutable_subject: true`), which names the org and repository by ID too. The subject the "GitHub
   Actions" scenario writes, `repo:autonomous-ai/openharness:environment:release`, never matches, and `azure/login`
   fails with `AADSTS700213: No matching federated identity record`. Only jobs in that environment can sign, and the
   environment's own rules decide which branches and tags those are.
5. **Role.** On the certificate profile (not the account or the subscription) → Access control (IAM), assign
   **Artifact Signing Certificate Profile Signer** to the app registration.

### 2. GitHub (repository admin)

1. **Environment.** The signing jobs run in the existing `release` environment. Add these to it as environment
   variables (Settings → Environments → `release`). They are identifiers, not secrets:

   | Variable | Value |
   | --- | --- |
   | `AZURE_CLIENT_ID` | the app registration's client ID |
   | `AZURE_TENANT_ID` | the tenant ID |
   | `AZURE_SUBSCRIPTION_ID` | the subscription holding the signing account |
   | `SIGNING_ENDPOINT` | the account's regional endpoint |
   | `SIGNING_ACCOUNT` | the account name |
   | `SIGNING_PROFILE` | the certificate profile name |

2. **Deployment branches and tags.** `release` allows branch `main` and tags `v*`, which covers `v*_desktop`,
   `v*_cli` and `v*_device` tag releases and runs dispatched from `main`. A Desktop candidate prepared from a PR branch
   (`make release-desktop ARGS="--prepare"`) is refused by the environment while signing is required: its
   `sign-windows` fails and the candidate is not made. Either prepare candidates from `main` after the merge, or add
   a branch pattern for candidate branches to the environment.

   Do not add required reviewers. A signing job that waits for approval holds the release run.
3. **Switch.** Settings → Secrets and variables → Actions → **Variables** (repository, not environment):
   `WINDOWS_SIGNING` = `required`. It has to be a repository variable because the jobs' `if:` reads it before any
   environment loads. Set it only after the first test below passes.

   `WINDOWS_SIGNING_PUBLISHER`, the certificate's common name, is optional: `AUTONOMOUS INC.` when unset. It has to be
   a repository variable too, not the environment's, because `windows-installer` reads it and has no environment. When it
   changes, the next Desktop release makes a new `Tim-install.exe`.

## First run and rollout

1. **Lint.** Run `actionlint .github/workflows/release.yml .github/workflows/release-desktop.yml
   .github/workflows/release-device.yml`. PR CI's `plan` job lints no release workflow.
2. **Desktop candidate.** Set `WINDOWS_SIGNING=required`, then from `main` run
   `make release-desktop ARGS="--prepare"` (or **Actions → Release desktop → Run workflow** with
   `prepare_only: true`). This builds, signs and verifies without publishing to users. Check that `sign-windows`
   lists each file, that its summary names AUTONOMOUS INC., and that `upload-windows` passes `check-windows-zip.py`.
3. **CLI dry run.** Run **Actions → Release → Run workflow** with the `metadata-test.json` path. `pty-sign` signs, and
   `windows-staging` publishes to `harness/staging-dry-run`.
4. **On a real PC** (Windows 11, Smart App Control on if possible), download the candidate's or staging installer in
   Edge:
   - File → Properties → Digital Signatures shows AUTONOMOUS INC. with a timestamp.
   - `Get-AuthenticodeSignature harness-install.exe` reports Valid.
   - Smart App Control lets the installer and app run.
   - Harness Device, from `make release-device ARGS="--prepare --platforms all"`: Smart App Control lets its installer,
     the app, an update (`/P /UPDATE`, which does not run the old `uninstall.exe`), a reinstall with `/P` over an
     install and an uninstall from Settings → Apps run, with no Code Integrity 3033 or 3089 event. Its uninstaller and
     NSIS's plugin DLLs are signed too (see What is signed).
   - SmartScreen shows the publisher. A new publisher can still get one prompt until reputation builds; record what
     you see.
5. **Docs.** Once a signed release is out, update the copy that says Windows is unsigned:
   - the `note:` in `docs/superpowers/specs/2026-10-19-windows-installer-design.md` (around line 258) and the installer
     UI text it describes
   - the SmartScreen and Smart App Control rows in that spec and in `2026-10-18-windows-desktop-design.md`
   - the antivirus note in `2026-10-16-windows-native-cli-design.md`

**Turning it off.** Set `WINDOWS_SIGNING` to anything other than `required`, or delete it. Releases then ship
unsigned again. Files already published stay validly signed, because each signature is timestamped.
A Desktop release made while it is off publishes a new, unsigned `Tim-install.exe`. Before turning it on again, ask for a
new one by hand ([desktop/RELEASE.md](../desktop/RELEASE.md#one-tim-installexe-over-releases)): the next release stops
on an unsigned last file.

## Design

- **Growth:** N/A. Nothing is stored. The Azure account logs each signing request; Azure retains those logs.
- **Concurrency:** N/A. Each release signs its own artifacts in its own job.
- **Read cost:** N/A.
- **Scale:** a Desktop release signs about 20 to 40 files, a CLI release 8 and a Harness Device release with Windows 18
  (per arch the exe, five plugin DLLs, `LangDLL.dll`, the uninstaller and the installer).
  The Basic plan includes 5,000 signatures a month, about 100 releases. The first warning is the Azure quota on the
  account's metrics page, or a `429` in the signing step.
- **Compatibility:** Windows does not care whether a file is signed. The updater and `install.ps1` compare sha256 from
  the manifest, which is computed after signing.
- **Migration and rollback:** see Turning it off. Prepared unsigned candidates are rebuilt automatically.
- **Audience:** Azure enforces it. Only the `release` environment's OIDC subject has the Signer role, and only
  on one certificate profile.
- **Identity:** a dedicated app registration with a federated credential. No person's login and no long-lived secret.
- **Failure:** a signing or verification failure fails the job, and with signing required that stops the Windows
  publish. Nothing ships unsigned silently.
- **Platforms:** Windows x64 and arm64, both signed on an x64 runner. macOS signing (`macos-signing`) is unchanged.

## Not covered yet

- **`harness-install.exe` does not check the publisher** of the zip it downloads; it relies on sha256 from the manifest.
  The Desktop updater does (#4435): it installs a version only when it is signed like the running app.
- **`windows-desktop.yml`'s staging release mode** builds unsigned staging packages. Add the same signing job there
  if staging E2E should cover signed files.
- **The Windows Node runtime** (`release-node-runtime-windows.yml`) republishes nodejs.org's `node.exe`, which the
  OpenJS Foundation already signs.
