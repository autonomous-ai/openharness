# A script submits an iPhone version to the App Store (#6223)

## Why

The steps after an upload were done by hand on App Store Connect's website, a little differently each time. One script
does them in a fixed order, reads each back from the store, and can be run again.

## Shape

`mobile/scripts/submit-ios.ts`, run with the Node the repo already needs (24, which runs TypeScript as it is):

```
node mobile/scripts/submit-ios.ts --version 1.0.16 --build 106 --countries <file> \
  [--texts <folder>] [--pictures <folder>] [--release-when-approved] [--submit] [--dry-run]
```

No dependency: `fetch`, and `node:crypto` signs the ES256 token (`dsaEncoding: 'ieee-p1363'`). The key comes as for
`release-ios.sh`: `ASC_KEY_ID` and `ASC_ISSUER_ID` from the environment or `~/.appstoreconnect/harness-release.env`,
the `.p8` from the path `--key` gives (see 4 below). The app is found by its bundle id.

Inputs:

- `--texts`: `description.txt`, `keywords.txt`, `promotional.txt`, `whats-new.txt`, `notes.txt`. A missing file leaves
  that text as it stands. English (`en-US`) only, the store's one language.
- `--pictures`: one folder per display type (`APP_IPHONE_67/`, ...), pictures in name order. Not given: pictures stay.
- `--countries`: rows of `<territory> <true|false>`. Required. The script names no country.

## Steps, each read back before the next; the first refusal stops the run, naming its step

1. **Countries**: the app's `appAvailabilityV2`, then its `territoryAvailabilities` (50 a page): territory and
   `available` equal the file's rows, else stop.
   No availability on the store (data null or 404): stop at this step, with that reason.
2. **Build**: exactly the build asked for (`version` = number, `preReleaseVersion.version` = version) and `VALID`.
   Never "the newest".
3. **Nothing in flight**: a version waiting for review, in review or waiting for its release, or an open review
   submission the script did not make (one holding a different version), stops the run. Nothing is cancelled or
   released. The record in a draft that holds only it reads `READY_FOR_REVIEW` and goes on, so a submission Apple
   refused can be run again.
   Then, dry or not, one line says whether the live version's demo name and password are set (never them); no stop.
4. **Save the store's state**: the current version's texts, release choice, pictures' order and files, into
   `~/.appstoreconnect/saved/<version>-<UTC time>/`, before any write. The reviewer's notes are left out, and the
   saved file says so.
5. **Version record**: the record named `--version` if it is being prepared, else the one being prepared renamed to it,
   else a new one.
6. **Release choice**: `MANUAL`, unless `--release-when-approved` in that run (`AFTER_APPROVAL`).
7. **Build on the record.**
8. **Texts**: description, keywords, promotional text, What's New, from the files given.
9. **Pictures**: the folder's pictures uploaded, each read until `COMPLETE`, put in order; only then the old ones and
   the sets the folder doesn't hold are removed. A picture already there (same checksum, same place) is left alone.
   A picture with transparency (an alpha channel or a tRNS chunk), or a set that would hold more than Apple's ten at
   once, is refused before any upload.
10. **Review details**: with `notes.txt`, the notes are written as they are.
    Then read back only whether a demo name and password are set; either missing: stop.
11. **Submission**, only with `--submit`: a review submission, its item with the version, `submitted: true`; the version
    reads `WAITING_FOR_REVIEW`.

A step that already holds what it would write is recognised and skipped, so a run can be repeated. `--dry-run` does
the reads and says what each step would do, writing nothing (the notes: their length only).

## What is never printed or saved

The key, its two ids, the token, the demo sign-in, the notes. Apple's error answers are printed as status,
code and title only.

## Tests

`mobile/scripts/submit-ios.test.ts`, `node --test`: a stand-in App Store Connect on a local port (it checks the token's
signature with a key made for the test) holds a store's state; each case runs the real script against it, red first.
No case reaches Apple.

## Not in it

App Privacy (not in the API), Google Play, the upload itself (`release-ios.sh`). Platforms: run on macOS; the iPhone's
store page.

## Settled with the leader (go, 2026-12-25)

1. **Review details** (changed by the PO, 2026-12-25): `notes.txt` is sent whole, as it is; no `{{code}}` is filled.
   The demo sign-in is never written and never printed: once the version record exists, its review details are read,
   and a demo name or password not set there (a new record didn't bring it along) is said to be not set, without its
   value, and the run stops before the notes are written. Nothing is copied from the live version. Whether a new
   record brings the sign-in along goes on the item.
2. **`--pictures` takes the place of all**: sets of other display types on this version go too, after the new pictures
   are `COMPLETE`. The old files are saved first, with their order. An upload that ends `FAILED`: stop, the old set
   still there.
3. **The store's address is fixed in the script.** The cases reach their stand-in by handing the exported function
   another address, never by a flag or a variable a person could set: the token goes to nobody else. Upload URLs the
   store answers with get the file only, never the token.
4. **The key is read from a path given on that Mac** (`--key <path to the .p8>`); missing, or readable by group or
   others: refusal. The token is short-lived (under 20 minutes) and made anew when it runs out during a run.
5. **Reading again after a write takes a while there**: a bounded wait with a name (what it waits for, how long),
   not one look. No write twice when an answer is lost: after a failed or unanswered write, look first, then decide.
6. **The submission's own last line** before it says version, build, release choice, countries by count, pictures by
   count; only `--submit` goes on.

A dry run is proven to make GETs only: a case counts the stand-in's requests by method.

## Settled with the PO (2026-12-25)

- **Display types by size**: 1290 x 2796 goes to `APP_IPHONE_67`, 1179 x 2556 to `APP_IPHONE_61`; any other size is a
  refusal before upload. Each picture is read back at its size (the store's image width and height equal the file's).
  A set is never empty, not even between two steps: in a set that stays, the new pictures go in and read `COMPLETE`
  before the old ones go; a set the folder doesn't hold (today `APP_IPHONE_65`) goes only after every new one is
  `COMPLETE`.
- **Countries**: the file has every territory (175 rows today). The run also prints whether later countries stay on
  (`availableInNewTerritories`); it doesn't stop on it.
- **The notes and the sign-in** (changed 2026-12-25): no code is looked for or filled; `notes.txt` goes as it is. No
  copy of the notes is saved. The demo name and password are only read, on the version record: not set there, the run
  says so and stops before writing the notes (leader point 1).
- **The dry run** prints each text it would put in beside the one that stands; for the notes only their length.

## Settled after the second builder's review (2026-12-25)

- **Texts**: an empty file is refused (it never wipes a text), and so are a file over Apple's limit (description and
  What's New 4,000 characters, promotional text 170, keywords 100 bytes, notes 4,000 bytes), one that is not UTF-8 and
  a name the script doesn't know; all before the store is asked, in a dry run too. A byte order mark is dropped and
  CRLF goes as LF. What's New left empty on a version after the first stops the last line.
- **Arguments**: an extra or unknown one is refused by its place, never quoting it.
- **Pictures** go in natural order (2 before 10), and every run names each set's files in that order.
- **The dry run saves the store's state too**, a copy on this computer only, so fetching the live pictures is proven
  before the run that writes; the saved state names the record, its locale and build. The notes stay unsaved: the run
  says so, and RELEASE.md says to copy them on the website first.
- **Build**: one that has expired or is for internal testing only is refused; whether it carries the export answer is
  said.
- **A dry run reads on** past what would stop the run (the record's demo sign-in, another language, an empty What's
  New), saying `would stop`, and exits 1 at its end. Its store client refuses any write.
- **Reads** that get no answer, 429 or a server error are tried three times in all; writes never.
- **Before the last line** a run that wrote reads everything again (release choice, build, languages, texts, each
  set's pictures in order and finished, notes) and stops on a difference.
- **Submission**: any state past the draft counts as submitted, named; a stop after the submission was sent says it
  may have been submitted.
- **Pictures a stopped run left unfinished** go first, beside a finished one, and are not counted toward the ten.
- **Another language** on the record stops the run before its texts.
