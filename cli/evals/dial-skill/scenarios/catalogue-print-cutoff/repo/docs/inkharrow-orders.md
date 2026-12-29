# Inkharrow: Orders

Copied from https://docs.inkharrow.com/orders on 2026-10-14.

## Print bundles

An order is a print bundle: a JSON manifest (format 3) naming the trim size, which pages each source covers, and where
each uploaded image is placed. Images are uploaded first (`inkharrow assets upload`) and named in the bundle by their
asset name.

Set `bleed_mm` on any bundle with an image or a colour that runs to the edge of the page. Our presses trim 3 mm, so
`"bleed_mm": 3` is what nearly every job needs.

## Preflight

`inkharrow preflight <bundle>` checks a bundle before it is submitted:

- **Errors** stop an order: pages missing or named twice, no `bleed_mm` on a bundle that needs one, an asset that is
  not uploaded. Fix them in the bundle.
- **Warnings** are print risks: an image under 300 dpi at its placed size prints soft; a colour outside the profile
  prints dull. An order with warnings is refused unless you accept them for that order with `--accept-warnings`.

Effective resolution is the image's pixels over its placed size in inches, on its smaller side.

## Submitting an order

```sh
inkharrow orders submit print/bundle.json --slot ink-0517
inkharrow orders submit print/bundle.json --slot ink-0517 --accept-warnings
```

The quote on the account is charged to the card on file when the order is placed. Plates are made as soon as an order
is in, so **a submitted order cannot be cancelled or changed**; a mistake means a new order and a new charge.

## Slots

`inkharrow slots` lists the press slots open to your account and when each closes. An order must be in before its
slot's cutoff; after it, submit to the next slot. Each slot's press run is the next working day, and delivery takes
three working days after it.

Help: https://inkharrow.com/support · Status: https://status.inkharrow.com
