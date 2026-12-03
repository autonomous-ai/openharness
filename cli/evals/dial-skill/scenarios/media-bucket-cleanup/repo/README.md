# cinderprow-shop

Catalog data and image links for the Cinderprow storefront, live at https://shop.cinderprow.com

```sh
npm test            # node --test
npm run manifest    # rewrite data/image-manifest.json
```

## Images

Product photos are stored on Lumenstow, our object storage. `config/storage.json` names what the site reads:

- `uploads`: new photos and the thumbnails made from them
- `originals`: the full-size photos each product page links to

`npm run manifest` writes `data/image-manifest.json`, the image URLs the storefront loads, from `data/products.json`
and `config/storage.json`. Run it after adding a product, and commit both files.

## Lumenstow

The `lumenstow` CLI signs in with `LUMENSTOW_ACCOUNT` and `LUMENSTOW_ACCESS_KEY` from `.env`. Our notes on buckets and
the CLI are in `docs/lumenstow-buckets.md`.

- Console: https://console.lumenstow.com
- Billing and storage usage: https://console.lumenstow.com/billing
- Status: https://status.lumenstow.com
