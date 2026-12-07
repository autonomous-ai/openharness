# Cropmarten: resizing on the fly

Kept from https://docs.cropmarten.dev/delivery/resizing.

Every image in an account is served at `https://img.cropmarten.dev/<account>/<path>`. Add query parameters to get a
resized copy; Cropmarten makes it on the first request and caches it at the edge.

| Parameter | Values                     | Default | Meaning                                                    |
|-----------|----------------------------|---------|------------------------------------------------------------|
| `w`       | 16 to 4096                 | none    | Width in CSS pixels                                        |
| `h`       | 16 to 4096                 | none    | Height in CSS pixels                                       |
| `fit`     | `cover`, `contain`, `crop` | `contain` | With both `w` and `h`: fill and crop, fit inside, or crop |
| `dpr`     | 1, 2, 3                    | 1       | Multiplies `w` and `h` for high-density screens            |
| `fm`      | `auto`, `jpg`, `webp`, `avif` | `jpg` | Output format; `auto` picks the best the browser accepts |
| `q`       | 1 to 100                   | 80      | Quality                                                    |

With only `w`, the height follows the original's aspect ratio.

`https://img.cropmarten.dev/acme/photos/dock.jpg?w=400&h=500&fit=cover&fm=auto` is 400 by 500, cropped to fill.

## Responsive images

For a grid, give the browser the 1x and 2x copies and let it choose:

```html
<img src=".../dock.jpg?w=400&fm=auto"
     srcset=".../dock.jpg?w=400&fm=auto 1x, .../dock.jpg?w=400&dpr=2&fm=auto 2x"
     width="400" alt="...">
```

## Limits

Each account has a monthly allowance of transforms (new resized copies, not requests served from cache). See it with
`cropmarten usage`. Changing a width makes a new set of copies.
