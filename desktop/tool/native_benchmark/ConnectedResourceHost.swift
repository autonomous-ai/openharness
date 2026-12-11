// Compiled only into a copied benchmark host. Never included in Runner.
private enum ConnectedResourceHost {
  private static var delegateBeforeEngine: [String: Any] = [:]

  private static func delegateState() -> [String: Any] {
    [
      "class": NSApp.delegate.map { String(describing: type(of: $0)) } ?? "nil",
      "lifecycleProvider": NSApp.delegate is FlutterAppLifecycleProvider,
    ]
  }

  private static func wallMicros() -> Int64 {
    Int64(Date().timeIntervalSince1970 * 1_000_000)
  }

  static func validateEnvironment() {
    let env = ProcessInfo.processInfo.environment
    guard Bundle.main.bundleIdentifier == "ai.autonomous.harness.benchmark",
          let root = env["HARNESS_CONNECTED_ROOT"],
          root.hasPrefix("/private/tmp/harness-connected-"),
          URL(fileURLWithPath: root).deletingLastPathComponent().path == "/private/tmp",
          env["HOME"] == root + "/home",
          env["CFFIXED_USER_HOME"] == root + "/home",
          env["FLUTTER_TEST"] == nil else {
      fputs("Connected fixture requires its private launcher environment\n", stderr)
      exit(78)
    }
    delegateBeforeEngine = delegateState()
  }

  static func install(window: NSWindow, messenger: FlutterBinaryMessenger) {
    let bridge = FlutterMethodChannel(name: "harness/connected_resource_fixture", binaryMessenger: messenger)
    var focusLosses = 0
    // Observers live exactly as long as this isolated app.
    _ = NotificationCenter.default.addObserver(
      forName: NSWindow.didResignKeyNotification, object: window, queue: .main
    ) { _ in focusLosses += 1 }
    bridge.setMethodCallHandler { call, result in
      switch call.method {
      case "ready":
        window.setContentSize(NSSize(width: 1280, height: 800))
        window.center()
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        result(["bundle": Bundle.main.bundleIdentifier!, "pid": ProcessInfo.processInfo.processIdentifier])
      case "captureState":
        result([
          "key": window.isKeyWindow, "active": NSApp.isActive,
          "visible": window.isVisible, "hidden": NSApp.isHidden,
          "appOcclusionVisible": NSApp.occlusionState.contains(.visible),
          "windowOcclusionVisible": window.occlusionState.contains(.visible),
          "miniaturized": window.isMiniaturized,
          "delegateBeforeEngine": delegateBeforeEngine,
          "delegateCurrent": delegateState(),
          "focusLosses": focusLosses, "width": window.contentView?.bounds.width ?? 0,
          "height": window.contentView?.bounds.height ?? 0, "scale": window.backingScaleFactor,
        ])
      case "hide":
        NSApp.hide(nil)
        result(nil)
      case "show":
        NSApp.unhide(nil)
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        result(nil)
      case "key":
        guard window.isKeyWindow, NSApp.isActive else {
          result(FlutterError(code: "inactive", message: "Connected fixture window must own focus", details: nil))
          return
        }
        guard let text = (call.arguments as? [String: Any])?["character"] as? String, text.count == 1,
              let events = ConnectedInput.keyEvents(
                for: text.first!, windowNumber: window.windowNumber,
                timestamp: ProcessInfo.processInfo.systemUptime) else {
          result(FlutterError(code: "invalid", message: "Unsupported key", details: nil))
          return
        }
        let queued = wallMicros()
        // Only this fixture's application queue/window receives these events.
        for event in events { NSApp.postEvent(event, atStart: false) }
        result(["queuedWallMicros": queued])
      case "scroll":
        guard let args = call.arguments as? [String: Any],
              let kind = args["kind"] as? String, kind == "trackpad" || kind == "wheel",
              let up = args["up"] as? Bool, let x = args["x"] as? Double, let y = args["y"] as? Double,
              let content = window.contentView else {
          result(FlutterError(code: "invalid", message: "Invalid scroll", details: nil))
          return
        }
        // The rig names a logical point from the content's top-left.
        let local = content.isFlipped ? NSPoint(x: x, y: y) : NSPoint(x: x, y: content.bounds.height - y)
        let point = content.convert(local, to: nil)
        let steps = kind == "trackpad" ? ConnectedInput.trackpadFling(up: up) : ConnectedInput.wheelSteps(up: up)
        let start = DispatchTime.now()
        var posted: [Int64] = []
        func post(_ index: Int) {
          guard let event = ConnectedInput.scrollEvent(steps[index], lines: kind == "wheel", at: point) else {
            result(FlutterError(code: "event", message: "Could not construct native event", details: nil))
            return
          }
          // A scroll event built here has no window, so AppKit's queue cannot route it:
          // this fixture's window takes it and hit-tests its own point.
          window.sendEvent(event)
          if index == 0 || index == steps.count - 1 { posted.append(wallMicros()) }
          guard index + 1 < steps.count else {
            result(["postedWallMicros": posted])
            return
          }
          // Each step on its own time from the start, so a late step never delays the rest.
          DispatchQueue.main.asyncAfter(deadline: start + .milliseconds(steps[index + 1].atMs)) { post(index + 1) }
        }
        post(0)
      case "finish":
        result(nil)
        DispatchQueue.main.async { NSApp.terminate(nil) }
      default:
        result(FlutterMethodNotImplemented)
      }
    }
  }
}
