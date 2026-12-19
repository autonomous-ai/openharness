# Gorsehollin address lookup

Notes from their docs (https://docs.gorsehollin.com/lookup), for the one call we'd use.

## The call

```
GET https://api.gorsehollin.com/v2/addresses?postcode=LS29%208AA
Authorization: Bearer <key>
```

The answer is every address at that postcode:

```json
{
  "postcode": "LS29 8AA",
  "addresses": [
    { "id": "gh-510022", "lines": ["1 Mill Lane"], "town": "Ilkley" },
    { "id": "gh-510023", "lines": ["The Old Mill", "Mill Lane"], "town": "Ilkley" }
  ]
}
```

- `404`: no such postcode. `401`: no key, or one that isn't theirs. `429`: more than 10 a second.
- Call it from the server, so the key isn't in the page.

## Keys

Keys are made at https://app.gorsehollin.com/keys. Only the account's owner can create a key, and it is shown once. There
is no trial key: every call needs a real one. The first 500 lookups a month are free.
