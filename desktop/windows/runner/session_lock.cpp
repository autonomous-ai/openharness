#include "session_lock.h"

#include <flutter/standard_method_codec.h>
#include <wtsapi32.h>

namespace {

// Whether this session is locked now. Windows 7 reported SessionFlags
// inverted; Flutter runs on Windows 10 and later, where WTS_SESSIONSTATE_LOCK
// means locked. A failed query says unlocked: the next lock is heard anyway.
bool SessionLocked() {
  LPWSTR buffer = nullptr;
  DWORD bytes = 0;
  if (!::WTSQuerySessionInformationW(WTS_CURRENT_SERVER_HANDLE,
                                     WTS_CURRENT_SESSION, WTSSessionInfoEx,
                                     &buffer, &bytes)) {
    return false;
  }
  const auto* info = reinterpret_cast<const WTSINFOEXW*>(buffer);
  const bool locked =
      info != nullptr && bytes >= sizeof(WTSINFOEXW) && info->Level == 1 &&
      info->Data.WTSInfoExLevel1.SessionFlags == WTS_SESSIONSTATE_LOCK;
  ::WTSFreeMemory(buffer);
  return locked;
}

// Retries a registration the session refused: WTSRegisterSessionNotification
// fails (RPC_S_INVALID_BINDING) while Remote Desktop Services is not ready
// yet, as for an app restored at sign-in. Every 5 s, at most 12 times: after
// a minute it gives up. Apart from RequestQuit's 0x4851 and the fonts' 0x4853.
constexpr UINT_PTR kRegisterTimer = 0x4854;
constexpr UINT kRegisterRetryMs = 5000;
constexpr int kRegisterRetries = 12;

}  // namespace

HarnessSessionLock::HarnessSessionLock(flutter::BinaryMessenger* messenger,
                                       HWND window)
    : window_(window) {
  channel_ = std::make_unique<flutter::MethodChannel<flutter::EncodableValue>>(
      messenger, "harness/session_lock",
      &flutter::StandardMethodCodec::GetInstance());
  // Holds this: the destructor removes the handler before this goes.
  channel_->SetMethodCallHandler([this](const auto& call, auto result) {
    if (call.method_name() != "state") {
      result->NotImplemented();
      return;
    }
    // Unregistered, no lock or unlock reaches Dart: say so rather than a
    // state that nothing would keep.
    if (!registered_) {
      result->Error("not_heard",
                    "This session's lock and unlock are not heard.");
      return;
    }
    result->Success(flutter::EncodableValue(SessionLocked()));
  });
  Register();
}

HarnessSessionLock::~HarnessSessionLock() {
  if (timer_ != 0) {
    ::KillTimer(window_, timer_);
  }
  if (registered_) {
    ::WTSUnRegisterSessionNotification(window_);
  }
  channel_->SetMethodCallHandler(nullptr);
}

void HarnessSessionLock::Register() {
  registered_ = ::WTSRegisterSessionNotification(
                    window_, NOTIFY_FOR_THIS_SESSION) != FALSE;
  if (registered_ || retries_ == kRegisterRetries) {
    if (timer_ != 0) {
      ::KillTimer(window_, timer_);
      timer_ = 0;
    }
    return;
  }
  if (timer_ == 0) {
    timer_ = ::SetTimer(window_, kRegisterTimer, kRegisterRetryMs, nullptr);
  }
}

void HarnessSessionLock::HandleMessage(UINT message, WPARAM wparam) {
  if (message == WM_TIMER && timer_ != 0 && wparam == timer_) {
    retries_++;
    Register();
    return;
  }
  if (message != WM_WTSSESSION_CHANGE) {
    return;
  }
  switch (wparam) {
    case WTS_SESSION_LOCK:
      channel_->InvokeMethod("locked", nullptr);
      break;
    case WTS_SESSION_UNLOCK:
      channel_->InvokeMethod("unlocked", nullptr);
      break;
  }
}
