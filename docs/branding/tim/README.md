# Tim

Tim is the Desktop app's name and icon (#5407): a navy rounded tile `#14223C` with a green T `#5FCB9F`.
`dock-mock.png` shows it in a light and a dark Dock.

## Files

| File | What it is |
|---|---|
| `tim-navy-plain.svg` | The master: 1024 canvas on the macOS icon grid, an 824 px tile 100 px in from each edge. |
| `tim-navy-plain-{128,64,32,16}.svg` | Hand-tuned cuts for the small sizes, each drawn for its own pixel grid. |
| `tim-navy-plain-{1024,512,256}.png` | Renders of the master. |
| `tim-navy-plain-{128,64,32,16}.png` | Renders of the hand-tuned cuts, at their own size. |
| `build_icons.py` | Puts the PNGs and the master in every place below; `--check` verifies them. |
| `dock-mock.png` | The icon in the Dock, a preview only. |

## Where each icon comes from

Every shipped PNG is a byte copy of one PNG here (the devices' one re-encoded with no metadata, same pixels); none is
resampled.

- **macOS** (`desktop/macos/Runner/Assets.xcassets/AppIcon.appiconset/`): `app_icon_{16,32,64,128}.png` are the
  hand-tuned cuts and `app_icon_{256,512,1024}.png` the master's renders. `Contents.json` is unchanged: each 2x slot
  takes the next size up (16@2x is the 32 cut). `app_icon.svg` is the master with a note on where it comes from.
- **In the app** (`desktop/assets/app_icon.png`: sign-in, About, the setup tour): the 256 render.
- **Windows** (`desktop/windows/runner/resources/app_icon.ico`): six PNG frames, written by Pillow. 16, 32 and 64 are
  the hand-tuned cuts as they are and 256 the master's render. 24 and 48 have no cut: each is the next larger cut
  (32, 64) reduced with LANCZOS.
- **Linux** (`desktop/linux/harness.png`): the 512 render.
- **Devices** (`.github/assets/apps/harness.png`): the 256 render's pixels with no ancillary PNG chunk, as every icon in
  that folder (`test_app_icons.py`). The Harness Max bakes it as the Desktop app's icon
  with `devices/harness-pro/firmware/scripts/gen_app_icons.py --max`; rerun that after a change here.

The phone and the website still wear the Harness logo, from `../app-logo/render-app-icon.swift`.

## Regenerate

From anywhere, with Pillow:

```sh
python3 -I docs/branding/tim/build_icons.py          # write every file above
python3 -I docs/branding/tim/build_icons.py --check  # write nothing; fail on any stale file
```

The check also reads the `.ico` back and compares each frame's pixels, and checks each macOS file's pixel size
against its `Contents.json` slot.
