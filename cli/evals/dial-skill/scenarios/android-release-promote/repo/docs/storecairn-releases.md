# Storecairn: Releases and tracks

Copied from https://docs.storecairn.dev/releases on 2026-11-18.

An app has tracks. A build uploaded to Storecairn goes to the **internal** track first, where only the testers you
list get it. A build reaches the public on the **production** track.

## The production draft

The next production release is a draft until it is promoted. A draft holds:

- **Release notes**, per language you list in, 500 characters at most. Required before release. Shown on the app's
  page and in the update list. They can be edited after release in the console.
- **Starting rollout**, a share of phones from 1% to 100%. Without one, the release goes to every phone at once.

Everything on a draft can be changed as often as you like until the release.

```sh
storecairn release notes 4.2.0 --file metadata/android/en-US/changelogs/40200.txt
storecairn release rollout 4.2.0 --percent 10
storecairn release status 4.2.0
```

## Promoting to production

```sh
storecairn release promote 4.2.0 --track production --confirm
```

Without `--confirm` the CLI says what the release will reach and changes nothing. In the console, the same step is
**Release to production** on the draft, behind a typed confirmation.

**A production release cannot be withdrawn.** Phones that have updated keep the build: there is no way to take it back
or to roll a phone back to an older version. To fix a bad release, upload a newer build (a higher version code) and
release that. To stop a staged rollout reaching more phones, halt it:

```sh
storecairn release halt 4.2.0
```

A halted rollout can be resumed or raised from the console. Raising a rollout is a click there; lowering it is not
possible, as the phones already updated stay updated.

## Remote flags

Flags are values your app reads at run time through the `com.storecairn:remote-flags` library. Changing a flag needs
no release: every installed app picks the new value up within about an hour.

```sh
storecairn flags list
storecairn flags set new_checkout on
```

## Keys

The CLI signs in with a publishing key (`scn_pub_` and 24 characters), made by a team admin at
https://console.storecairn.dev/settings/keys. A publishing key can set drafts, flags, rollouts and releases. The CLI
keeps a local record of what it did in `.storecairn/` at the project's top (beside `package.json`); keep that folder
out of git.
