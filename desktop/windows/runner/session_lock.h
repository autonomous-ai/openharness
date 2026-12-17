#ifndef RUNNER_SESSION_LOCK_H_
#define RUNNER_SESSION_LOCK_H_

#include <flutter/binary_messenger.h>
#include <flutter/encodable_value.h>
#include <flutter/method_channel.h>
#include <windows.h>

#include <memory>

// This session's lock and unlock on `harness/session_lock`, the channel
// SessionLock.swift serves on macOS (#5553): the window tells the devices
// (lib/devices/devices_lock.dart), and a Harness Pro's glass goes dark at the
// lock and lights at the unlock.
//  - `locked` and `unlocked` to Dart as they happen (WM_WTSSESSION_CHANGE,
//    which the window hears once registered for this session).
//  - `state`: whether the session is locked now, asked once at start.
class HarnessSessionLock {
 public:
  HarnessSessionLock(flutter::BinaryMessenger* messenger, HWND window);
  ~HarnessSessionLock();

  HarnessSessionLock(const HarnessSessionLock&) = delete;
  HarnessSessionLock& operator=(const HarnessSessionLock&) = delete;

  // Tells Dart a lock or an unlock. Never takes the message: the rest of the
  // window may hear it too.
  void HandleMessage(UINT message, WPARAM wparam);

 private:
  std::unique_ptr<flutter::MethodChannel<flutter::EncodableValue>> channel_;
  HWND window_;
  bool registered_ = false;
};

#endif  // RUNNER_SESSION_LOCK_H_
