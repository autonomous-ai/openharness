# Plan: Tim's framed icon (#5611)

The spec is in 2026-12-17-tim-framed-icon-design.md. The leader's go: #5611 issuecomment-7797568750 ("Post the plan in a few lines, then build"). The plan comment is issuecomment-7797582788.

1. **Red.** The generator's checks (`build_icons.py --check`, `test_app_icons.py` and any icon test) expect the framed master's outputs, including `AppIcon.icon`. They fail on today's files.
2. **Master and generator.**
   - Add `tim-framed.svg`.
   - `build_icons.py` renders every output from it with one geometry rule for small sizes, and writes `AppIcon.icon` (`icon.json` plus its layers).
   - Remove the old masters and cuts.
   - Update the README.
3. **Generated files.**
   - Regenerate everything.
   - Add `AppIcon.icon` to `desktop/macos/Runner.xcodeproj`.
   - Check a local build with Xcode 27.3: `assetutil` shows the Icon Composer rendition, and the bundle's icon has no second plate in light and dark.
4. **Runners.** Move the three macOS Desktop build jobs to `macos-26`. Then 2 independent security reviews, each naming its head.
5. **Evidence and gates.**
   - Before and after renders, the iOS 180 px icon, and a side-by-side with the mockup.
   - `desktop-macos`, and the mobile checks the changed paths map to.
