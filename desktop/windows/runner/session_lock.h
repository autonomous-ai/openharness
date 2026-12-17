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
//    which the window hears once registered for this session), and the state
//    then once a retried registration holds.
//  - `state`: whether the session is locked now, asked once at start; null
//    when that is not known, and the error `not_heard` while the session
//    refuses the registration, which is retried every 5 s for a minute.
class HarnessSessionLock {
 public:
  HarnessSessionLock(flutter::BinaryMessenger* messenger, HWND window);
  ~HarnessSessionLock();

  HarnessSessionLock(const HarnessSessionLock&) = delete;
  HarnessSessionLock& operator=(const HarnessSessionLock&) = delete;

  // Tells Dart a lock or an unlock, and retries a refused registration on its
  // own WM_TIMER. Never takes the message: the rest of the window may hear it
  // too.
  void HandleMessage(UINT message, WPARAM wparam);

 private:
  // Registers this window for the session's changes; while that is refused,
  // keeps a retry timer until the retries run out. A retry that holds tells
  // Dart the state.
  void Register();

  std::unique_ptr<flutter::MethodChannel<flutter::EncodableValue>> channel_;
  HWND window_;
  bool registered_ = false;
  int retries_ = 0;
  UINT_PTR timer_ = 0;
};

#endif  // RUNNER_SESSION_LOCK_H_
