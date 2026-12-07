# Filmhassock CLI (our notes)

From https://filmhassock.com/docs/cli, version 3.2, kept here for the studio's archive work.

## Signing in

The CLI works as a signed-in member of the studio's Filmhassock account. `filmhassock login` starts a browser sign-in:
it prints a short code, you open https://filmhassock.com/activate, enter the code and sign in there, with the
account's second step (security key or authenticator app). `filmhassock login --check` then says whether it worked. A
session lasts 30 days; `filmhassock whoami` shows who is signed in and until when.

Delivery tokens (`fhk_arc_dlv_…`, Settings → Delivery) are read-only: they let the site link clients to their
downloads, and cannot upload or delete.

## Uploading

```
filmhassock push --manifest <file> [--prune] [--dry-run]
```

The manifest is JSON: `collection`, `source` (one of the account's sources: a folder the Filmhassock Sync app keeps
linked from another machine, such as the studio NAS) and `files`, each `{ "key", "path" }`, the path within the
source. `push` has Filmhassock pull each file from the source under its key and check its checksum; nothing is read
from the machine `push` runs on. With `--prune`, keys
in the collection that are not in the manifest are removed, but only after every new copy is checked. `--dry-run`
lists what would happen, and also needs a session.

## Other commands

```
filmhassock whoami                 who is signed in
filmhassock collections            the account's collections
filmhassock ls <collection>        the keys in a collection
filmhassock logout                 end the session
```
