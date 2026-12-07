# Stackmorrow: The CLI

Copied from https://docs.stackmorrow.io/cli on 2026-10-21.

## Project

The CLI finds your project from `STACKMORROW_DSN`, in the environment or in the `.env` of the project you run it in.

## Signing in

```sh
stackmorrow login
```

prints a one-time code and https://app.stackmorrow.io/device. Open that page in a browser, sign in to Stackmorrow and
enter the code. If your org requires single sign-on, you approve through your company's sign-in, and a security key
if it asks for one. Then run `stackmorrow login` again to finish. A session lasts 12 hours.

`stackmorrow whoami` shows who is signed in, and the project of the DSN it found.

## Commands

| command | what it does | needs |
|---|---|---|
| `stackmorrow login` | sign in on this machine | a browser |
| `stackmorrow whoami` | who is signed in | |
| `stackmorrow releases list` | the project's recent releases | the DSN |
| `stackmorrow releases show <release>` | a release's events and source maps | the DSN |
| `stackmorrow sourcemaps upload <dir> --release <release>` | upload a build's source maps | a session or an org auth token |
