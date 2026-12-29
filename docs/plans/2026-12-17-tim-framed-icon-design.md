# Tim's framed icon, on every platform, with an Icon Composer icon for macOS 26+ (#5611)

## Why

macOS 26 and later put Tim's classic icon on a light grey plate. The boss liked that framed look, and Diego approved it for every platform on 12-17: "ok apply logo nay di, nho fix vu Icon Composer". The frame becomes Tim's own art, and an Icon Composer `.icon` makes macOS 26+ draw it with no second plate.

## The art: one master, `docs/branding/tim/tim-framed.svg` (1024 square)

The numbers are measured from the plate render the boss saw (the leader's call, #5611 issuecomment-7798175110).

- **Frame:** a grey squircle filling the icon, a gradient from #DCDCDC (top) to #BDBDBD (bottom), with a faint white top edge.
- **Tile:** flat navy #14223C, inset 16% of the icon on each side, so it is 68% of the frame. Its corner radius is 11% of the tile's size (7.5% of the icon).
- **T:** green #5FCB9F inside the tile. The vertical bar sits at 43.7% of the tile's width and is 2.9% of the tile thick. The horizontal arm runs from the bar to the tile's right edge, at 43.7% of the tile's height.

## The outputs (`build_icons.py` writes them; `--check` verifies them)

- **macOS:**
  - The classic `AppIcon.appiconset`, for macOS 15 and earlier: the framed art on the macOS icon grid.
  - `AppIcon.icon`, for macOS 26 and later: the frame gradient as the background, then the tile and the T as two layers.
- **Windows** `.ico` and **Linux** PNG: the framed squircle on a transparent canvas.
- **iOS:** a full-bleed square, flattened with no alpha. The frame fills it, and iOS's own mask rounds it.
- **Android:**
  - Adaptive: the frame is the background, and the tile with the T is the foreground.
  - Legacy PNGs: the framed art.
  - The monochrome layer and the status-bar mark stay the T alone.
- **In-app logos** (desktop and mobile) and the devices' `harness.png`: the 256 render.
- **Small sizes:** drawn from the master's geometry by one rule, with every edge on whole pixels. The old navy-only masters and the hand-tuned cuts are removed.

## The toolchain

An `.icon` compiles only with Xcode 26 or later. The `macos-15` runner image defaults to Xcode 16.4, and `macos-26` defaults to Xcode 26.6 (actions/runner-images readmes, image 20261207). So these three jobs move to `macos-26`:
- `release-desktop.yml` `build-macos`;
- `desktop-internal-build.yml` `build-macos`;
- `desktop-update-pair.yml` `macos`.

The leader picked the runner over an Xcode select, so there is one way to do it. The workflow change needs 2 security reviews and the PM's hand merge.

## Not in it

The website and the README logo stay as they are. The Harness Max's baked app icons are rebaked here (`gen_app_icons.py --max`, the leader's call (a), issuecomment-7798175110), so one icon stays everywhere; they reach a Max only when Diego says to flash.
