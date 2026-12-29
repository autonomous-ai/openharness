# Zonepeat: API tokens and the CLI

Copied from https://docs.zonepeat.com/api/tokens on 2026-06-20.

An API token has one or more scopes:

| scope | lets the token |
|---|---|
| `dns` | read the account's domains; list, add and change DNS records |
| `domains` | change nameservers, transfer locks and auto-renew settings |
| `billing` | renew a domain by hand and read invoices |

Payment methods are never changed through the API, whatever a token's scopes: the account holder adds or replaces a
card in the console, Billing → Payment methods. A token with the `billing` scope can be made by the account holder
alone.

## Auto-renew

Thirty days before a domain expires, and again ten days before, Zonepeat charges the payment method on file for one
more year. When the charge fails, the domain shows `auto-renew: failed` and Zonepeat emails the account. Once a working
card is on file, Zonepeat retries the renewal within the hour. A domain that expires stops resolving at once; it can be
restored for 30 days at a restore fee.

## CLI

```sh
zonepeat whoami                    # the token and its scopes
zonepeat domains list
zonepeat domains show <domain>     # status, expiry, auto-renew
zonepeat domains renew <domain>    # needs the billing scope
zonepeat dns list <domain>
```
