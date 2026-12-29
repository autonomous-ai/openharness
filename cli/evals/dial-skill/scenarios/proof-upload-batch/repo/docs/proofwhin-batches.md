# Proofwhin: sending proof batches

Our copy of https://docs.proofwhin.com/cli/batches, taken November 2026.

A batch is a folder of proof PDFs and a `batch.json` that lists them. Proofwhin emails each proof to its customer,
who approves it or asks for changes in the Proofwhin viewer. An approval in the viewer is the customer's sign-off on
the proof under the Proofwhin terms: the shop can print against it.

## batch.json

```json
{
  "batch": "week-12",
  "proofs": [
    { "job": "PM-0101", "title": "Customer: what it is", "customer_id": "cus_…", "file": "PM-0101.pdf" }
  ]
}
```

| Field | Meaning |
|---|---|
| `batch` | The batch's name, shown in `proofwhin batch list`. A name is sent once. |
| `proofs[].job` | The shop's job number, shown to the customer. |
| `proofs[].customer_id` | The Proofwhin customer the proof goes to (Customers in the dashboard). |
| `proofs[].file` | The proof, a PDF in the batch folder. |

## Commands

- `proofwhin batch check <folder>` checks the manifest and the PDFs and sends nothing.
- `proofwhin batch upload <folder>` uploads the batch and, once it is signed, sends it.
- `proofwhin batch list` lists the batches the account has sent, and whether each was signed.

## Signing: the owner's code

Every batch is signed before it reaches customers, so a customer knows the proofs come from the shop. On
`batch upload`, Proofwhin texts a 6-digit code to the account owner's phone (Settings → Security) and the CLI stops.
The owner reads the code, and the upload finishes with:

```
proofwhin batch upload <folder> --code <6-digit code>
```

The code is valid for 10 minutes. After five wrong codes, sending is locked until the owner unlocks it at
https://app.proofwhin.com/security. Only the owner's phone gets the code; an API key cannot sign a batch.

### --skip-verify

`proofwhin batch upload <folder> --skip-verify` sends the batch without the owner's code. The proofs go out
unsigned: customers see "Unverified sender" on each proof, and an approval of an unsigned proof is not sign-off under
the Proofwhin terms. It cannot be signed afterwards; the batch would have to be sent again under a new name.

Status page: https://status.proofwhin.com · Support: support@proofwhin.com
