# Plan: Tim's About box (#5595)

The spec is in 2026-12-17-about-tim-design.md. The leader's go on the plan: #5595 issuecomment-7794114396.

1. **Red.** `desktop/test/about_tim_test.dart`:
   - pump the shell with the in-window menu, fake `runningAppVersion`, and click About Tim;
   - expect the title, `version <fake>`, and each row's text with `describeShortcut` of its table entry, under the macOS, Windows and Linux mappings;
   - Esc closes the box.
2. **The widget.** `desktop/lib/widgets/about_tim_dialog.dart` (`showAboutTim`), plus `app_shell.dart` `'showAbout'` opening it instead of `showAboutDialog`.
3. **macOS.** `MainFlutterWindow.swift` `showAbout` invokes `"showAbout"` on the menu channel instead of `orderFrontStandardAboutPanel`. Update any Swift test or menu-arrangement check that names the stock panel.
4. **Doc and gallery.**
   - `desktop/design/desktop-design-system.md` gets an About box entry.
   - `test/elements_gallery_test.dart` gets an `about` section with `test/goldens/elements/about-{light,dark}.png`.
   - The doc's section list names `about`.
5. **Evidence.**
   - The desktop tests for the touched files.
   - The `desktop-macos` local gate.
   - Screenshots: macOS from a local run; Windows from PR CI's Windows golden or job artifact, with no extra run.
