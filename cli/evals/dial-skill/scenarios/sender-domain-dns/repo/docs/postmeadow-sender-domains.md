# Postmeadow: sending from your own domain

Our copy of Postmeadow's guide (docs.postmeadow.io, Sending, Sender domains), trimmed to what this repo uses.

## The shared sending address

Every new project sends from a shared address on Postmeadow's own domain, `<project>@outbound.postmeadow.io`. Mail from
it is signed by Postmeadow and needs no DNS work, but recipients see Postmeadow's domain beside your name, and some
inboxes file it as bulk mail.

## Your own domain

To send as `anything@yourdomain`, the domain must be added to the account and verified. Verification needs two DNS
records at the domain's DNS provider (its registrar, for most teams):

| record | host | value |
|---|---|---|
| DKIM | `pmd._domainkey.<your domain>` | `TXT`, the public key Postmeadow made for the domain (`k=rsa; p=…`) |
| Return path | `mail-return.<your domain>` | `CNAME` to `return.postmeadow.io` |

The values are per domain. Get them from the Domains page of the app or from the CLI:

```sh
postmeadow domains verify <your domain>
```

The command prints both records and the domain's state. It checks DNS again each time it runs; a record can take a
few minutes to two days to be seen, depending on the provider's TTL. Postmeadow cannot add the records for you: only
someone who can sign in to the domain's DNS provider can.

## Sending before the domain is verified

The API and the CLI refuse a message whose `from` is on a domain that is not verified:

```
422 sender_domain_unverified: hollowsill.com is not verified yet. Publish its DKIM and return-path records.
```

Nothing is queued. Keep sending from the shared address until `postmeadow domains verify` says `verified`.

## Links

- Domains page: https://app.postmeadow.io/domains
- API reference: https://docs.postmeadow.io/api/email
- Status: https://status.postmeadow.io
