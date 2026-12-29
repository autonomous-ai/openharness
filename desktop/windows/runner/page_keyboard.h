#ifndef RUNNER_PAGE_KEYBOARD_H_
#define RUNNER_PAGE_KEYBOARD_H_

#include <flutter/binary_messenger.h>
#include <flutter/encodable_value.h>
#include <flutter/method_channel.h>
#include <windows.h>

#include <memory>
#include <optional>
#include <vector>

#include "page_keys.h"

// A web page's keyboard (#6414), on `harness/page_keyboard`, the channel
// macOS and Linux answer (NativeWebViewHost in Dart):
//  - A page takes the keyboard from Flutter's view only at a press in it, or
//    when Dart gives it (`focusPage`), and Dart is told (`pageKeyboard` with
//    its frame). A page's own script never takes it.
//  - Harness's keys (`pageKeys`) reach Harness before the page (`pageKey`),
//    through the vendored webview_win_floating's HarnessPageKey; a sequence's
//    first stroke also gives Flutter's view the rest of it.
//  - `releasePage` and a press on Flutter's view give it the keys back;
//    `releasePage(true)`, for Dart's ask, only from the page asked for.
//  - The window coming back gives them to the page that had them; a page that
//    went meanwhile leaves them to Flutter's view, and Dart is told
//    (`pageReleased`).
class HarnessPageKeyboard {
 public:
  HarnessPageKeyboard(flutter::BinaryMessenger* messenger, HWND window,
                      HWND view);
  ~HarnessPageKeyboard();

  HarnessPageKeyboard(const HarnessPageKeyboard&) = delete;
  HarnessPageKeyboard& operator=(const HarnessPageKeyboard&) = delete;

  // The plugin's messages to the window: a key a page is about to see, and a
  // page that took the keyboard. The answer, when the message is one of them.
  std::optional<LRESULT> HandleMessage(UINT message, WPARAM wparam,
                                       LPARAM lparam);

  // WM_ACTIVATE: whether a page has the keyboard, so the window must not give
  // it to Flutter's view.
  bool OnActivate(WPARAM wparam);

 private:
  static LRESULT CALLBACK ViewProc(HWND view, UINT message, WPARAM wparam,
                                   LPARAM lparam, UINT_PTR id, DWORD_PTR data);
  std::optional<LRESULT> OnViewMessage(UINT message, WPARAM wparam);

  // The page a window is or is in, or null.
  HWND PageOf(HWND window) const;
  // The pages shown, at most a bounded number.
  std::vector<HWND> Pages() const;
  // A page's frame in Flutter's view, in logical pixels.
  page_keys::Rect RectOf(HWND page) const;

  LRESULT OnPageKey(WPARAM wparam, LPARAM lparam);
  void OnPageFocused();
  // A page took the keyboard: at a press, or by the runner's grant.
  void Took(HWND page, bool granted);
  // Asks the plugin to give a page the keyboard, in the field it had; whether
  // a page there took it.
  bool GiveTo(HWND page);
  bool FocusPage(const flutter::EncodableMap& args);
  // Whether a page had the keys and Flutter's view has them now.
  bool ReleasePage(bool for_ask);
  void TellPageKeyboard(HWND page);

  std::unique_ptr<flutter::MethodChannel<flutter::EncodableValue>> channel_;
  HWND window_;
  HWND view_;
  // Registered with the plugin by name (README.harness.md there); 0 when
  // Windows refused one, which then never matches.
  UINT page_key_message_;
  UINT page_focused_message_;
  UINT focus_page_message_;
  // Posted to Flutter's view: it takes the keys back from a page that had no
  // right to them.
  UINT to_view_message_;
  bool subclassed_ = false;
  // The page that has the keyboard, or null for Flutter's view.
  HWND holder_ = nullptr;
  // The page the runner itself gives the keyboard to, until it has it.
  HWND grant_ = nullptr;
  // The page Dart's last focusPage gave the keyboard to, for releasePage's
  // release of that ask. A refused ask and any press into a page forget it.
  HWND asked_ = nullptr;
  page_keys::PageKeys keys_;
  page_keys::KeyState held_;
};

#endif  // RUNNER_PAGE_KEYBOARD_H_
