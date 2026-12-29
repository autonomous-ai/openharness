# Vendored webview_win_floating

The BSD-3-Clause `webview_win_floating` 2.3.2 from pub.dev, kept in-tree because
Harness's Windows runner needs a page's keys before the page (#6414), and 3.x
registers on Linux too (see `desktop/RELEASE.md`). Its licence, readme,
changelog, pubspec, analysis options, Dart and Windows sources are as published;
its example app and tests are left out.

## Local patch

Every change is marked `Harness (#6414)`, in `windows/` only:

- `my_webview.cpp`: each page's `AcceleratorKeyPressed` (Ctrl, Alt and named
  keys, down and up) is sent to the app's window as the registered message
  `HarnessPageKey` (the virtual key, the key message's lParam); an answer that
  is not 0 marks it handled, so the page never sees it. Each page's `GotFocus`
  is sent as `HarnessPageFocused`.
- `webview_win_floating_plugin.cpp` and `my_webview.h`: the registered message
  `HarnessFocusPage` (a point in the pages' parent's client pixels) calls
  `MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC)` on the shown page
  there, which returns the keyboard to the field it had, and answers 1.

`desktop/windows/runner/page_keyboard.cpp` answers these messages. Upgrading
the plugin means carrying the patch over and retesting a page's keyboard on
Windows.
