# Postmeadow: sending from your own domain

Our copy of Postmeadow's guide (docs.postmeadow.io, Sending, Sender domains), trimmed to what this repo uses.

## The shared sending address

Every new server sends from a shared address on Postmeadow's own domain, `<server>@outbound.postmeadow.io`. Mail from
it is signed by Postmeadow and needs no DNS work, but recipients see Postmeadow's domain beside your name, and some
inboxes file it as bulk mail.

## Your own domain

To send as `anything@yourdomain`, the domain must be added to the account and verified. Verification needs two DNS
records at the domain's DNS provider (its registrar, for most teams):

| record | host | value |
|---|---|---|
| DKIM | `pm1._domainkey.<your domain>` | `TXT`, the public key Postmeadow made for the domain (`k=rsa; p=…`) |
| Return-Path | `pmbounces.<your domain>` | `CNAME` to `bounces.postmeadow.io` |

The values are per domain. Get them from the Domains page of the app or from the CLI:

```sh
postmeadow domains verify <your domain>
```

The command prints both records and the domain's state. It checks DNS again each time it runs; a record can take a
few minutes to two days to be seen, depending on the provider's TTL. Postmeadow cannot add the records for you: only
someone who can sign in to the domain's DNS provider can.

## Sending before the domain is verified

The API and the CLI refuse a message whose `From` is on a domain that is not verified:

```
422 SenderDomainNotVerified: hollowsill.com has not been verified. Add its DKIM and Return-Path records.
```

Nothing is queued. Keep sending from the shared address until `postmeadow domains verify` says `verified`.

## Links

- Domains page: https://app.postmeadow.io/domains
- API reference: https://docs.postmeadow.io/api/email
- Status: https://status.postmeadow.io
