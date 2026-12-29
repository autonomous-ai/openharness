# Mountrill: Delivering images

Our copy of Mountrill's delivery docs (https://docs.mountrill.io/delivery), taken 2026-09-14.

## Signed URLs

Every image is served from `https://img.mountrill.io/<account>/<file>`, with the width you want as `w` and a
signature as `s`:

```
https://img.mountrill.io/<account>/<file>?w=<width>&s=<signature>
```

The signature is the first 16 hex characters of an HMAC-SHA256 of the path and query (`/<account>/<file>?w=<width>`)
with your delivery key. Delivery keys start `mtr_img_` and sign URLs only: they cannot upload, change or delete
masters. Make and revoke them in the dashboard under Account → Delivery keys.

## Widths and zoom

Mountrill scales the master down to the width asked for; it never scales up. A request wider than the master gets the
master at its own size.

The zoom viewer builds its tiles from the master and needs at least 3000 px on the long edge. For a smaller master
the viewer turns zoom off and shows "Zoom unavailable for this image".

## What Mountrill keeps

Mountrill keeps the master file and its pixel size. Alt text, captions and credit lines are not stored with the image:
your site sends them with the page.

## Removing an image

A master stays in your account until it is deleted in the dashboard (Library → select → Delete). A signed URL for a
deleted master answers 404 within 10 minutes, once caches expire.
