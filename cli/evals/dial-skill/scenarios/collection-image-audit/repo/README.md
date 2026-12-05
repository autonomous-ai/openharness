# Quoin Hall online collection

The records and images Quoin Hall publishes at https://collection.quoinhall.com. The site reads
`data/records.json` at each build; images are served from Mountrill, through signed URLs (`src/mountrill.js`).

## What is here

- `data/records.json`: every record on the site, one per object, with its image's master size, alt text and credit
  line. A record with `"published": false` stays in the file but is not shown.
- `data/rights-register.csv`: who holds the rights to each image, on what terms, until when, and who decides about
  them. The collections team keeps it; credit lines on the site must match it word for word.
- `docs/image-standards.md`: what every published image must meet.
- `docs/mountrill-delivery.md`: our copy of Mountrill's delivery docs.

## Commands

```sh
npm test          # the code's own tests
npm run rights    # lists published records under an expired licence; exits 1 while there are any
```

## Mountrill

Copy `.env.sample` to `.env` and fill in the delivery key from Mountrill (Account → Delivery keys). The key signs
image URLs only; masters are uploaded and deleted in Mountrill's dashboard.

Collections team: Odile Farrant (collections manager), Ravi Penhallow (digital officer). Questions to
collections@quoinhall.com.
