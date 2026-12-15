# Tim

Tim is the Desktop app's name and icon (#5407): a navy rounded tile `#14223C` with a green T `#5FCB9F` turned 90°
counter-clockwise (logo B): one shape, a line the tile's full height at x 460..484 and from it an arm to the right
edge at y 460..484, in the 1024 master.

The mark is one shape at every size, so no seam shows where two parts meet. The cuts put it on whole pixels: one
pixel wide below 64 px, `round(24 * n / 1024)` from 64 px up, its first pixel at `round(472 * n / 1024 - width / 2)`
(the full-bleed set: 464 and 32, its master's 448..480). The 16 to 48 px grid-margin cuts are Diego's; the others
follow the same rule with each cut's own tile.
`dock-mock.png` shows it in a light and a dark Dock.

## Files

Two sets of the same art. The grid-margin set sits on the macOS icon grid; the full-bleed set fills its canvas.

| File | What it is |
|---|---|
| `tim-navy-plain.svg` | The grid-margin master: 1024 canvas on the macOS icon grid, an 824 px tile 100 px in from each edge. |
| `tim-navy-plain-{128,64,48,32,24,16}.svg` | Its hand-tuned cuts for the small sizes, each drawn for its own pixel grid. |
| `tim-navy-plain-{1024,512,256}.png` | Renders of the grid-margin master. |
| `tim-navy-plain-{128,64,48,32,24,16}.png` | Renders of its hand-tuned cuts, at their own size. |
| `fullbleed/tim-navy-fullbleed.svg` | The full-bleed master: the tile edge to edge on a 1024 canvas. |
| `fullbleed/tim-navy-fullbleed-{256,128,64,48,32,24,16}.svg` | Its hand-tuned cuts. |
| `fullbleed/tim-navy-fullbleed-1024.png` | Render of the full-bleed master. |
| `fullbleed/tim-navy-fullbleed-{256,128,64,48,32,24,16}.png` | Renders of its hand-tuned cuts, at their own size. |
| `build_icons.py` | Puts the PNGs and the master in every place below; `--check` verifies them. |
| `dock-mock.png` | The icon in the Dock, a preview only. |

## Where each icon comes from

Every shipped PNG is a byte copy of one PNG here, or its pixels re-encoded with no metadata. The one resample is
Linux's 512.

Grid-margin set (macOS's icon grid expects the art to carry its margin):

- **macOS** (`desktop/macos/Runner/Assets.xcassets/AppIcon.appiconset/`): `app_icon_{16,32,64,128}.png` are the
  hand-tuned cuts and `app_icon_{256,512,1024}.png` the master's renders. `Contents.json` is unchanged: each 2x slot
  takes the next size up (16@2x is the 32 cut). `app_icon.svg` is the master with a note on where it comes from.
- **In the app** (`desktop/assets/app_icon.png`: sign-in, About, the setup tour): the 256 render.
- **Devices** (`.github/assets/apps/harness.png`): the 256 render's pixels with no ancillary PNG chunk, as every icon in
  that folder (`test_app_icons.py`). It follows that folder's other macOS app icons, which carry the same grid margin;
  the generator crops every icon to its tile anyway. The Harness Max bakes it as the Desktop app's icon with
  `devices/harness-pro/firmware/scripts/gen_app_icons.py --max`; rerun that after a change here.

Full-bleed set (Windows and Linux add no margin, so the tile fills the canvas):

- **Windows** (`desktop/windows/runner/resources/app_icon.ico`): six PNG frames written by Pillow, none resampled: 16,
  24, 32, 48, 64 and 256 are the full-bleed cuts as they are.
- **Linux** (`desktop/linux/harness.png`): the full-bleed 1024 render halved to 512 with LANCZOS (there is no 512 cut).
  The T's edges fall on even pixels at 1024, so they stay on whole pixels at 512.

The phone and the website still wear the Harness logo, from `../app-logo/render-app-icon.swift`.

## Regenerate

From anywhere, with Pillow:

```sh
python3 -I docs/branding/tim/build_icons.py          # write every file above
python3 -I docs/branding/tim/build_icons.py --check  # write nothing; fail on any stale file
```

The check also reads the `.ico` back and requires each frame's pixels to be its full-bleed cut's, byte for byte, checks
Linux's pixels against the halved 1024, and checks each macOS file's pixel size against its `Contents.json` slot.
