import Cocoa
import FlutterMacOS

/// Tells Dart when this Mac's session locks and unlocks, and whether it is locked now, on `harness/session_lock`
/// (#5553): the window tells the devices (`lib/devices/devices_lock.dart`), and a Harness Pro's glass goes dark at the
/// lock and lights at the unlock.
///
/// Swift calls Dart with `locked` and `unlocked` as they happen; Dart asks `state` once at start.
enum SessionLock {
  private static var channel: FlutterMethodChannel?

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
    // Posted by loginwindow to every app in the session. On the main queue, where the channel is used.
    let center = DistributedNotificationCenter.default()
    for (name, method) in [("com.apple.screenIsLocked", "locked"), ("com.apple.screenIsUnlocked", "unlocked")] {
      center.addObserver(forName: Notification.Name(name), object: nil, queue: .main) { _ in
        channel.invokeMethod(method, arguments: nil)
      }
    }
    Self.channel = channel
  }

  /// Whether the screen is locked now: the session's dictionary holds `CGSSessionScreenIsLocked` only while it is.
  private static func isLocked() -> Bool {
    guard let session = CGSessionCopyCurrentDictionary() as? [String: Any] else { return false }
    return session["CGSSessionScreenIsLocked"] as? Bool ?? false
  }
}
