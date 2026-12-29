# Tunnelyard app and CLI changelog

Copied from https://tunnelyard.io/changelog; only the releases we ran.

## 4.2.3

- The menu bar shows how long the current sign-in has left.
- `tunnelyard status --json` adds `signedIn`.

## 4.2.0

- `tunnelyard hosts` lists the hosts a device can reach, by name.
- Faster reconnects after a Mac wakes from sleep.

## 4.1.0

- Admins can set how long a sign-in lasts, from 1 to 24 hours.

## 4.0.0

- Sign-in moves into the app. A device signs in with the team's SSO, then a security key touch; `tunnelyard login`
  no longer takes a password or a one-time code.
- Auth keys connect servers only.
