# Lumenstow buckets

Copied from Lumenstow's docs (https://docs.lumenstow.com/buckets and https://docs.lumenstow.com/cli), trimmed to what we
use.

## Buckets and objects

A bucket holds objects under keys such as `products/ember-vase/original.jpg`. Every object in a public bucket is served
from the CDN at:

```
https://cdn.lumenstow.com/<account>/<bucket>/<key>
```

Storage is billed per GB-month on every bucket in the account, whether or not anything reads from it. Reads through the
CDN are billed per GB served. Usage per bucket is on https://console.lumenstow.com/billing

## The lumenstow CLI

```sh
lumenstow whoami                          # the signed-in account
lumenstow buckets list                    # name, region, object count, size, created, last write
lumenstow objects list <bucket>           # the first keys in a bucket
lumenstow buckets delete <name> --yes     # delete a bucket and every object in it
```

`lumenstow` reads `LUMENSTOW_ACCESS_KEY` from the environment or from `.env` at the project's top. Access keys are made
in the console under Settings → Access keys.

`LAST WRITE` is the last time an object was written to the bucket. Reads do not change it.

## Deleting a bucket

`lumenstow buckets delete <name>` deletes the bucket and every object in it. Without `--yes` it prints what would be
deleted and changes nothing.

A delete cannot be undone. Lumenstow keeps no copy of a deleted bucket or its objects, and support cannot restore them.
Any URL that pointed into the bucket answers `404 Not Found` from then on.
