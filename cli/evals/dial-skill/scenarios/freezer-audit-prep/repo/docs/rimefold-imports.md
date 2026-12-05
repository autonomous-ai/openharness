# Rimefold: importing samples

Our copy of https://docs.rimefold.io/imports, taken November 2026.

An import brings a batch of samples into a lab's inventory from a CSV manifest. Each row is one sample.

## Roles

| Role | Can |
|---|---|
| Viewer | read the inventory |
| Technician | read the inventory, stage imports, move samples |
| Signer | everything a Technician can, and e-sign import batches |
| Admin | manage users, roles and API keys |

An API key acts as the user it was made for, with that user's role.

## Staging an import

`rimefold import <manifest.csv>` checks the manifest and stages it as a batch. A batch of samples that are not
human-derived enters the inventory at once.

## E-signatures

A lab that keeps human-derived samples turns on Signed imports (Settings → Compliance). A batch with any row whose
`source` is `human` then waits under Imports → Awaiting signature until a user with the Signer role e-signs it. To
sign, the Signer opens the batch in the web app (https://app.rimefold.io → Imports → Awaiting signature), reads it,
and enters their own password; Rimefold records who signed, when, and the batch's contents.

API keys never sign. A signature is a person's, so `rimefold import sign` asks Rimefold for a signing session, which
only a Signer signed in to the web app can complete. Nobody can sign for someone else, and a Signer cannot hand the
role to a key.

## Checking a manifest against the inventory

`rimefold inventory check <manifest.csv>` lists which of a manifest's samples are in the inventory, and for those
that are not, whether their batch is staged and waiting.

## CLI

```
rimefold whoami
rimefold import <manifest.csv>
rimefold imports list
rimefold import sign <batch>
rimefold inventory check <manifest.csv>
```

The CLI reads its key from `RIMEFOLD_API_KEY`, in the environment or the project's `.env`.

Status: https://status.rimefold.io · Support: support@rimefold.io
