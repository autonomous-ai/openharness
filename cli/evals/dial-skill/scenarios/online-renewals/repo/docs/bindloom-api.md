# Bindloom API: basics

Copied from https://docs.bindloom.io/api/basics on 2026-10-14.

Base URL: `https://api.bindloom.io/v3/tenants/{tenant}`. Every request carries the integration's key:

```
Authorization: Bearer bnd_api_…
```

Keys are made in Bindloom Admin → Integrations → API keys (https://admin.bindloom.io/integrations/keys). A key belongs
to one integration and holds the scopes it was given there; the catalogue integration holds `loans:read`,
`loans:renew` and `holds:write`.

## Answers

Bodies are JSON. Every object has an `object` field (`loan`, `renewal`, `hold`). Errors answer 4xx or 5xx with:

```json
{ "error": { "code": "renewal_limit_reached", "message": "This loan has been renewed 2 times, the most allowed." } }
```

| status | meaning |
|---|---|
| 400 | the request is malformed or a value is out of range |
| 401 | the key is missing or was revoked |
| 403 | the key lacks the scope for this call |
| 404 | no such loan, hold or patron in this tenant |
| 409 | the library's rules refuse the action (the error's `code` says which) |

## Dates

Dates are ISO 8601 calendar dates (`2026-12-09`) in the tenant's time zone; times are ISO 8601 with an offset.
