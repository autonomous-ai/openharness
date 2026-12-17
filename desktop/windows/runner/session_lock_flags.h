#ifndef RUNNER_SESSION_LOCK_FLAGS_H_
#define RUNNER_SESSION_LOCK_FLAGS_H_

#include <windows.h>
#include <wtsapi32.h>

#include <optional>

// Whether WTSINFOEX_LEVEL1_W.SessionFlags says the session is locked (#5553),
// as Microsoft documents it: WTS_SESSIONSTATE_LOCK (0x0) is locked,
// WTS_SESSIONSTATE_UNLOCK (0x1) unlocked, and WTS_SESSIONSTATE_UNKNOWN
// (0xFFFFFFFF) or any other value not known, never a guess. Windows 7 and
// Windows Server 2008 R2 report LOCK and UNLOCK the other way round; Flutter
// runs on Windows 10 and later, so this app never meets them.
//
// Apart from session_lock.cpp, without Flutter, so that
// integration_test/windows_runner_native tests it.
inline std::optional<bool> SessionLockedFromFlags(LONG flags) {
  switch (flags) {
    case WTS_SESSIONSTATE_LOCK:
      return true;
    case WTS_SESSIONSTATE_UNLOCK:
      return false;
    default:
      return std::nullopt;
  }
}

#endif  // RUNNER_SESSION_LOCK_FLAGS_H_
