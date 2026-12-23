# Tim

Tim is the Desktop and phone apps' name and icon (#5407). The icon is framed (#5611): a grey squircle, a navy tile
`#14223C` inside it and a green T `#5FCB9F` turned 90° counter-clockwise (logo B) on the tile. Its numbers match the
plate render macOS 26 drew around the old icon, the look the boss picked.

## The source

`tim-framed.svg`, a 1024 square, is the one source. Every icon below is drawn from it by `build_icons.py`.

- **The frame:** a continuous-corner squircle filling the square, a gradient from `#DCDCDC` at the top to `#BDBDBD`
  at the bottom, with a faint white top edge (the `frame-edge` inner shadow).
- **The tile:** flat, inset 16% of the icon on each side (68% of the frame), its corner radius 11% of the tile.
- **The T:** one shape. The line is the tile's full height at 43.7% of the tile's width, 2.9% of the tile thick; the
  arm runs from it to the tile's right edge at 43.7% of the tile's height, as thick.

The script reads the frame's path, the tile, the T, the colours and the frame's inner shadow from the SVG. Edit the SVG,
then regenerate.

## Small sizes

One rule draws every size from 16 px to 1024 px, so each edge stays sharp:

- The frame sits in a box of whole pixels: the canvas, or the macOS icon grid (824 in 1024, its edges at
  `round(100 × n / 1024)`).
- A straight edge at `u` in the master (the tile's sides, the T's first edges) falls on the whole pixel
  `a + round(u × F / 1024)`, for a frame box from pixel `a` and `F` pixels wide.
- The T is `max(1, round(t × F / 1024))` pixels thick from its first edge, the same for the line and the arm.
- The corners and the frame's inner shadow scale with `F` and are antialiased: drawn 4 or 8 times larger and averaged
  down.

## Where each icon goes

- **macOS 15 and earlier** (`desktop/macos/Runner/Assets.xcassets/AppIcon.appiconset/`): `app_icon_{16,32,64,128,256,512,1024}.png`,
  the framed art on the macOS icon grid. `Contents.json` is unchanged: each 2x slot takes the next size up.
  `app_icon.svg` is the master with a note.
- **macOS 26 and later** (`desktop/macos/Runner/AppIcon.icon/`): an Icon Composer document, in the Runner target as
  `AppIcon`.
  - `icon.json`: the frame's gradient as the background, in light and in dark.
  - One group, the T (`Assets/t.svg`) over the tile (`Assets/tile.png`).
  - No glass, specular highlight, translucency or shadow: macOS draws the framed look and adds no plate of its own.
  - It needs Xcode 26 or later; the macOS Desktop builds run on `macos-26`.
- **Windows** (`desktop/windows/runner/resources/app_icon.ico`): frames of 16, 24, 32, 48, 64 and 256, the framed
  squircle filling a transparent canvas.
- **Linux** (`desktop/linux/harness.png`): the same at 512.
- **In the Desktop app** (`desktop/assets/app_icon.png`: sign-in, About, the setup tour): the macOS 256.
- **iOS** (`mobile/ios/Runner/Assets.xcassets/AppIcon.appiconset/`): every slot in its `Contents.json`, a full-bleed
  square of the frame with the tile and the T, flattened with no alpha. App Store Connect refuses alpha; iOS rounds
  the corners itself.
- **Android 8 and later**, adaptive (`mobile/android/app/src/main/res/`):
  - `mipmap-anydpi-v26/ic_launcher.xml` names the layers.
  - `drawable/ic_launcher_background.xml`: the frame's gradient over the 72 dp the launcher shows.
  - `drawable/ic_launcher_foreground.xml`: the tile and the T where the frame puts them.
  - `drawable/ic_launcher_monochrome.xml`: the T alone, for themed icons.
- **Android 7**: `mipmap-*/ic_launcher.png`, the framed art.
- **The status bar**: `drawable/ic_stat_tim.xml`, the T alone in white, one path, at a weight that reads at 24 dp.
- **In the phone app** (`mobile/assets/app_icon.png`: sign-in and setup): the framed 256.
- **Devices** (`.github/assets/apps/harness.png`): the macOS 256 with no ancillary PNG chunk, as every icon in that
  folder (`test_app_icons.py`). The Harness Max bakes it as the Desktop app's icon with
  `devices/harness-pro/firmware/scripts/gen_app_icons.py --max`; rerun that after a change here.
- **The Play listing** (`mobile/scripts/build_play_graphics.py`) draws from the iOS square, into
  `mobile/store/google-play/`. Rerun it after a change here, and put the two files on the listing.

The website and the repository's README still wear the Harness logo, from `../app-logo/render-app-icon.swift`.

## Regenerate

From anywhere, with Pillow:

```sh
python3 docs/branding/tim/build_icons.py          # write every file above
python3 docs/branding/tim/build_icons.py --check  # write nothing; fail on any difference
```

The check compares every PNG's pixels and mode with the master's render and requires no ancillary chunk. It reads the
`.ico` back frame by frame, compares the text files byte for byte, and checks each macOS file's pixel size against its
`Contents.json` slot. `devices/harness-pro/firmware/test/test_app_icons.py` runs it.
