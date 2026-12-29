#include "flutter_window.h"

#include <optional>
#include <utility>

#include "flutter/generated_plugin_registrant.h"
#include "community_links.h"
#include "single_instance.h"

namespace {

// RequestQuit's deadline for Flutter's exit request.
constexpr UINT_PTR kQuitTimer = 0x4851;
constexpr UINT kQuitTimeoutMs = 5000;

}  // namespace

FlutterWindow::FlutterWindow(const flutter::DartProject& project)
    : project_(project) {}

FlutterWindow::~FlutterWindow() {}

void FlutterWindow::RequestQuit() {
  if (quitting_) {
    return;
  }
  quitting_ = true;
  HWND window = GetHandle();
  if (window == nullptr) {
    ::PostQuitMessage(0);
    return;
  }
  if (::SetTimer(window, kQuitTimer, kQuitTimeoutMs, nullptr) == 0 ||
      !::PostMessageW(window, WM_CLOSE, 0, 0)) {
    ::DestroyWindow(window);
  }
}

bool FlutterWindow::AcceptCommandLine(const std::wstring& command_line) {
  if (quitting_) {
    return false;
  }
  HarnessCommunityLinks::Instance().DeliverCommandLine(command_line);
  return true;
}

bool FlutterWindow::OnCreate() {
  if (!Win32Window::OnCreate()) {
    return false;
  }

  RECT frame = GetClientArea();

  // The size here must match the window dimensions to avoid unnecessary surface
  // creation / destruction in the startup path.
  flutter_controller_ = std::make_unique<flutter::FlutterViewController>(
      frame.right - frame.left, frame.bottom - frame.top, project_);
  // Ensure that basic setup of the controller was successful.
  if (!flutter_controller_->engine() || !flutter_controller_->view()) {
    return false;
  }
  RegisterPlugins(flutter_controller_->engine());
  flutter::BinaryMessenger* messenger =
      flutter_controller_->engine()->messenger();
  HarnessCommunityLinks::Instance().Attach(messenger);
  notifications_ = std::make_unique<HarnessNotifications>(messenger);
  clipboard_image_ =
      std::make_unique<HarnessClipboardImage>(messenger, GetHandle());
  fonts_ = std::make_shared<HarnessFonts>(messenger, GetHandle());
  fonts_->Start();
  session_lock_ = std::make_unique<HarnessSessionLock>(messenger, GetHandle());
  SetChildContent(flutter_controller_->view()->GetNativeWindow());
  // After the view has the window for a parent: it watches the view's focus.
  page_keyboard_ = std::make_unique<HarnessPageKeyboard>(
      messenger, GetHandle(), flutter_controller_->view()->GetNativeWindow());

  flutter_controller_->engine()->SetNextFrameCallback([&]() {
    this->Show();
  });

  // Flutter can complete the first frame before the "show window" callback is
  // registered. The following call ensures a frame is pending to ensure the
  // window is shown. It is a no-op if the first frame hasn't completed yet.
  flutter_controller_->ForceRedraw();

  return true;
}

void FlutterWindow::OnDestroy() {
  // A popup or channel callback may retain the native receiver until unwind;
  // detach its messenger now, before destroying the Flutter engine.
  const auto fonts = std::move(fonts_);
  if (fonts) {
    fonts->Shutdown();
  }
  clipboard_image_ = nullptr;
  // Unregistered while the window and Flutter's view still exist.
  page_keyboard_ = nullptr;
  session_lock_ = nullptr;
  // Every feature's channel goes before the engine its messenger belongs to.
  HarnessCommunityLinks::Instance().Detach();
  notifications_ = nullptr;
  if (flutter_controller_) {
    flutter_controller_ = nullptr;
  }

  Win32Window::OnDestroy();
}

LRESULT
FlutterWindow::MessageHandler(HWND hwnd, UINT const message,
                              WPARAM const wparam,
                              LPARAM const lparam) noexcept {
  // WM_HARNESS_QUIT (single_instance.h): Harness.exe asks the app to quit
  // through its main window, before an uninstall or an install over it.
  if (IsHarnessQuitMessage(message)) {
    RequestQuit();
    return 0;
  }

  const auto fonts = fonts_;
  if (fonts && fonts->HandleMessage(message, wparam)) {
    return 0;
  }

  // Heard, not taken: WM_WTSSESSION_CHANGE goes on to Flutter and its plugins.
  if (session_lock_) {
    session_lock_->HandleMessage(message, wparam);
  }

  if (message == WM_TIMER && wparam == kQuitTimer) {
    // Flutter did not finish its exit in time: leave without it.
    ::KillTimer(hwnd, kQuitTimer);
    ::DestroyWindow(hwnd);
    return 0;
  }

  // A page's key or focus, from the vendored webview_win_floating.
  if (page_keyboard_) {
    if (const std::optional<LRESULT> answer =
            page_keyboard_->HandleMessage(message, wparam, lparam)) {
      return *answer;
    }
  }

  // Give Flutter, including plugins, an opportunity to handle window messages.
  if (flutter_controller_) {
    std::optional<LRESULT> result =
        flutter_controller_->HandleTopLevelWindowProc(hwnd, message, wparam,
                                                      lparam);
    if (result) {
      return *result;
    }
  }

  switch (message) {
    case WM_FONTCHANGE:
      flutter_controller_->engine()->ReloadSystemFonts();
      break;
    case WM_ACTIVATE:
      // A page that had the keyboard has it back, and keeps it while the
      // window is inactive; otherwise Win32Window gives it to Flutter's view.
      if (page_keyboard_ && page_keyboard_->OnActivate(wparam)) {
        return 0;
      }
      break;
  }

  return Win32Window::MessageHandler(hwnd, message, wparam, lparam);
}
