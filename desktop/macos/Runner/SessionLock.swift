import Cocoa
import FlutterMacOS

/// Tells Dart when this Mac's session locks and unlocks, and whether it is locked now, on `harness/session_lock`
/// (#5553): the window tells the devices (`lib/devices/devices_lock.dart`), and a Harness Pro's glass goes dark at the
/// lock and lights at the unlock.
///
/// Swift calls Dart with `locked` and `unlocked` as they happen; Dart asks `state` once at start.
enum SessionLock {
  private static var receiver: SessionLockReceiver?

  /// Sets up `harness/session_lock` and its two observers, for the app's life.
  static func install(messenger: FlutterBinaryMessenger) {
    let channel = FlutterMethodChannel(name: "harness/session_lock", binaryMessenger: messenger)
    channel.setMethodCallHandler { call, result in
      guard call.method == "state" else {
        result(FlutterMethodNotImplemented)
        return
      }
      result(isLocked())
    }
    // Posted by loginwindow to every app in the session, on the main thread, where the channel is used. AppKit holds a
    // distributed notification for an app that is not active until it is, coalesced to the last, unless it is to be
    // delivered at once: at a lock Harness is mostly hidden or behind another app.
    let receiver = SessionLockReceiver(channel: channel)
    let center = DistributedNotificationCenter.default()
    for (name, selector) in [
      ("com.apple.screenIsLocked", #selector(SessionLockReceiver.locked)),
      ("com.apple.screenIsUnlocked", #selector(SessionLockReceiver.unlocked)),
    ] {
      center.addObserver(
        receiver, selector: selector, name: Notification.Name(name), object: nil,
        suspensionBehavior: .deliverImmediately)
    }
    Self.receiver = receiver
  }

  /// Whether the screen is locked now: the session's dictionary holds `CGSSessionScreenIsLocked` only while it is.
  private static func isLocked() -> Bool {
    guard let session = CGSessionCopyCurrentDictionary() as? [String: Any] else { return false }
    return session["CGSSessionScreenIsLocked"] as? Bool ?? false
  }
}

/// Hears loginwindow's lock and unlock and says each to Dart. The selector form of `addObserver` is the one that takes
/// a suspension behaviour.
private final class SessionLockReceiver: NSObject {
  private let channel: FlutterMethodChannel

  init(channel: FlutterMethodChannel) {
    self.channel = channel
  }

  deinit {
    DistributedNotificationCenter.default().removeObserver(self)
  }

  @objc func locked(_ notification: Notification) {
    channel.invokeMethod("locked", arguments: nil)
  }

  @objc func unlocked(_ notification: Notification) {
    channel.invokeMethod("unlocked", arguments: nil)
  }
}
