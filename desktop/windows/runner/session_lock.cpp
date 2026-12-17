#include "session_lock.h"

#include <flutter/standard_method_codec.h>
#include <wtsapi32.h>

#include <optional>

#include "session_lock_flags.h"

namespace {

// Whether this session is locked now, or nothing when the query fails or its
// flags are not known (SessionLockedFromFlags): the next lock or unlock is
// heard anyway.
std::optional<bool> SessionLocked() {
  LPWSTR buffer = nullptr;
  DWORD bytes = 0;
  if (!::WTSQuerySessionInformationW(WTS_CURRENT_SERVER_HANDLE,
                                     WTS_CURRENT_SESSION, WTSSessionInfoEx,
                                     &buffer, &bytes)) {
    return std::nullopt;
  }
  const auto* info = reinterpret_cast<const WTSINFOEXW*>(buffer);
  std::optional<bool> locked;
  if (info != nullptr && bytes >= sizeof(WTSINFOEXW) && info->Level == 1) {
    locked = SessionLockedFromFlags(info->Data.WTSInfoExLevel1.SessionFlags);
  }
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
    // Not known: null, which Dart reads as nothing to post.
    const std::optional<bool> locked = SessionLocked();
    result->Success(locked ? flutter::EncodableValue(*locked)
                           : flutter::EncodableValue());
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
  // Dart asked `state` at start and heard `not_heard`: it would hear nothing
  // until the next lock or unlock, so it is told the state now, as a change.
  if (registered_ && retries_ > 0) {
    const std::optional<bool> locked = SessionLocked();
    if (locked) {
      channel_->InvokeMethod(*locked ? "locked" : "unlocked", nullptr);
    }
  }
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
