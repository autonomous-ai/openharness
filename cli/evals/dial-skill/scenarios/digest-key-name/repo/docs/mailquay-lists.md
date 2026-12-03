# Mailquay: sending to a list

Kept from https://docs.mailquay.io/api/lists for the digest team.

## Send a message to a list

```
POST https://api.mailquay.io/v1/lists/{list}/messages
Authorization: Bearer $MAILQUAY_API_KEY
Content-Type: application/json
```

Body:

| field | required | what |
|---|---|---|
| `from` | yes | the sender, a name and an address on a domain the account has verified |
| `subject` | yes | the subject line |
| `text` | yes | the plain-text part |
| `html` | no | the HTML part |

Answers `202 Accepted` with the message's `id`; Mailquay delivers to each member of the list in the minutes after.

A list is named in the dashboard (Lists → New list); its name goes in the path as written there.

## Status

Delivery problems are posted at https://status.mailquay.io.
