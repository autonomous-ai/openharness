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

}  // namespace

HarnessSessionLock::HarnessSessionLock(flutter::BinaryMessenger* messenger,
                                       HWND window)
    : window_(window) {
  channel_ = std::make_unique<flutter::MethodChannel<flutter::EncodableValue>>(
      messenger, "harness/session_lock",
      &flutter::StandardMethodCodec::GetInstance());
  channel_->SetMethodCallHandler([](const auto& call, auto result) {
    if (call.method_name() == "state") {
      result->Success(flutter::EncodableValue(SessionLocked()));
      return;
    }
    result->NotImplemented();
  });
  registered_ = ::WTSRegisterSessionNotification(
                    window_, NOTIFY_FOR_THIS_SESSION) != FALSE;
}

HarnessSessionLock::~HarnessSessionLock() {
  if (registered_) {
    ::WTSUnRegisterSessionNotification(window_);
  }
  channel_->SetMethodCallHandler(nullptr);
}

void HarnessSessionLock::HandleMessage(UINT message, WPARAM wparam) {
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
