import Cocoa
import FlutterMacOS
import WebKit
import XCTest
@testable import Harness

class RunnerTests: XCTestCase {

  func testExample() {
    // If you add code to the Runner application, consider adding tests here.
    // See https://developer.apple.com/documentation/xctest for more information about using XCTest.
  }

}

/// App Nap: hidden, Harness keeps its timers and sockets running, and the Mac still sleeps when idle.
final class AppNapTests: XCTestCase {
  /// The power assertions this process holds that keep an idle Mac awake.
  private func sleepPreventingAssertions() throws -> [String] {
    let pmset = Process()
    let pipe = Pipe()
    pmset.executableURL = URL(fileURLWithPath: "/usr/bin/pmset")
    pmset.arguments = ["-g", "assertions"]
    pmset.standardOutput = pipe
    try pmset.run()
    let output = String(decoding: pipe.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
    pmset.waitUntilExit()
    let pid = ProcessInfo.processInfo.processIdentifier
    return output.split(separator: "\n").map(String.init)
      .filter { $0.contains("pid \(pid)(") && $0.contains("PreventUserIdleSystemSleep") }
  }

  func testTheRunningAppHoldsTheActivity() {
    XCTAssertNotNil((NSApp.delegate as? AppDelegate)?.appNapActivity)
  }

  func testLaunchHoldsTheActivityAndQuitEndsIt() throws {
    let app = AppDelegate()
    app.applicationDidFinishLaunching(Notification(name: NSApplication.didFinishLaunchingNotification))
    XCTAssertNotNil(app.appNapActivity)
    XCTAssertEqual(try sleepPreventingAssertions(), [], "the activity must still let an idle Mac sleep")
    app.applicationWillTerminate(Notification(name: NSApplication.willTerminateNotification))
    XCTAssertNil(app.appNapActivity)
  }
}

/// The native tab row: it scrolls only sideways, and each tab's × sits in the middle of the tab's body.
final class SwarmTabStripTests: XCTestCase {
  private func verticalSwipe(_ dy: Int32) -> NSEvent {
    let event = CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 2, wheel1: dy, wheel2: 0, wheel3: 0)!
    return NSEvent(cgEvent: event)!
  }

  func testStripHasNoVerticalElasticity() {
    let scroll = SwarmStripScrollView(frame: NSRect(x: 0, y: 0, width: 300, height: 40))
    XCTAssertEqual(scroll.verticalScrollElasticity, .none)
    XCTAssertEqual(scroll.horizontalScrollElasticity, .automatic)
  }

  // A synthetic wheel event never moves an NSScrollView here (a plain one stays put too), so this
  // drives the two ways an offset reaches the clip view: AppKit's wheel and elastic scrolling ask
  // constrainBoundsRect, and scroll(to:) / scrollToVisible set it directly.
  func testNothingMovesTheStripVertically() {
    let scroll = SwarmStripScrollView(frame: NSRect(x: 0, y: 0, width: 300, height: 40))
    // Taller than the strip, so any vertical offset that gets through is visible.
    let document = NSView(frame: NSRect(x: 0, y: 0, width: 900, height: 80))
    scroll.documentView = document
    let proposed = NSRect(x: 0, y: 20, width: 300, height: 40)
    XCTAssertEqual(scroll.contentView.constrainBoundsRect(proposed).origin.y, 0)
    scroll.contentView.scroll(to: NSPoint(x: 0, y: 20))
    XCTAssertEqual(scroll.contentView.bounds.origin.y, 0)
    document.scrollToVisible(NSRect(x: 600, y: 60, width: 100, height: 20))
    XCTAssertEqual(scroll.contentView.bounds.origin, NSPoint(x: 400, y: 0))
  }

  func testOverflowingTabsStillScrollSidewaysOnAVerticalSwipe() {
    let scroll = SwarmStripScrollView(frame: NSRect(x: 0, y: 0, width: 300, height: 40))
    scroll.documentView = NSView(frame: NSRect(x: 0, y: 0, width: 900, height: 40))
    scroll.scrollWheel(with: verticalSwipe(-30))
    XCTAssertGreaterThan(scroll.contentView.bounds.origin.x, 0)
    XCTAssertEqual(scroll.contentView.bounds.origin.y, 0)
  }

  func testContentAndCloseCentreOnTheTabBody() {
    for height in [40, 30] as [CGFloat] {
      let bounds = NSRect(x: 0, y: 0, width: 200, height: height)
      let body = SwarmTabGeometry.shapeRect(in: bounds)
      let close = SwarmTabGeometry.closeFrame(in: bounds)
      XCTAssertEqual(body.maxY, height - SwarmTabGeometry.topInset)
      XCTAssertEqual(SwarmTabGeometry.contentCenterY(in: bounds), body.midY, "height \(height)")
      XCTAssertEqual(close.midY, body.midY, "height \(height)")
      XCTAssertTrue(body.contains(close), "× \(close) leaves the body \(body)")
    }
  }

  // The pane's close button (PaneCloseButton): a 28pt square, here as large as the tab's body
  // allows, with one gap above, below and to the body's straight right side.
  func testCloseIsASquareWithEvenGaps() {
    for (height, side) in [(40, 28), (30, 24)] as [(CGFloat, CGFloat)] {
      let bounds = NSRect(x: 0, y: 0, width: 200, height: height)
      let body = SwarmTabGeometry.shapeRect(in: bounds)
      let close = SwarmTabGeometry.closeFrame(in: bounds)
      XCTAssertEqual(close.width, close.height, "height \(height)")
      XCTAssertEqual(close.width, side, "height \(height)")
      let below = close.minY - body.minY, above = body.maxY - close.maxY
      let right = bounds.maxX - SwarmTabGeometry.shoulder - close.maxX
      XCTAssertEqual(below, above, "height \(height)")
      XCTAssertEqual(right, above, "height \(height)")
    }
  }
}

/// The titlebar redraws only what an update changes: Dart sends one on nearly every app change, and
/// a control that repaints (or turns off and on) each time flickers like a reload.
final class SwarmTitlebarUpdateTests: XCTestCase {
  private final class Messenger: NSObject, FlutterBinaryMessenger {
    var handlers: [String: FlutterBinaryMessageHandler] = [:]
    func send(onChannel channel: String, message: Data?) {}
    func send(onChannel channel: String, message: Data?, binaryReply callback: FlutterBinaryReply? = nil) {
      callback?(nil)
    }
    func setMessageHandlerOnChannel(_ channel: String,
                                    binaryMessageHandler handler: FlutterBinaryMessageHandler? = nil)
      -> FlutterBinaryMessengerConnection {
      handlers[channel] = handler
      return 0
    }
    func cleanUpConnection(_ connection: FlutterBinaryMessengerConnection) {}
    func call(_ method: String, _ arguments: Any?) {
      let message = FlutterStandardMethodCodec.sharedInstance()
        .encode(FlutterMethodCall(methodName: method, arguments: arguments))
      handlers["harness/swarm_tabs"]?(message) { _ in }
    }
  }

  private func descendants(of view: NSView) -> [NSView] {
    view.subviews + view.subviews.flatMap(descendants(of:))
  }

  /// Marked for drawing, as AppKit keeps it for a layer-backed view (the row is one).
  private func dirty(_ views: [NSView]) -> [String] {
    views.filter { $0.needsDisplay || $0.layer?.needsDisplay() == true }.map { "\(type(of: $0))" }
  }

  private struct Row {
    let window: NSWindow
    let messenger: Messenger
    let titlebar: SwarmTitlebar
    let strip: NSView
  }

  private func row(_ state: [String: Any]) -> Row? {
    let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1100, height: 600),
      styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
    window.contentView = NSView()
    let messenger = Messenger()
    let titlebar = SwarmTitlebar(window: window, messenger: messenger)
    messenger.call("configure", [:])
    messenger.call("update", state)
    guard let strip = window.titlebarAccessoryViewControllers.first?.view else {
      XCTFail("the row is not in the title bar")
      return nil
    }
    strip.layoutSubtreeIfNeeded()
    flush(Row(window: window, messenger: messenger, titlebar: titlebar, strip: strip))
    return Row(window: window, messenger: messenger, titlebar: titlebar, strip: strip)
  }

  private func flush(_ row: Row) {
    row.window.layoutIfNeeded()
    row.window.displayIfNeeded()
    // Offscreen, AppKit leaves layer-backed views marked: draw them now.
    for view in [row.strip] + descendants(of: row.strip) { view.layer?.displayIfNeeded() }
  }

  private func state(enabled: Bool = true, stripEnabled: Bool = true) -> [String: Any] {
    [
      "enabled": enabled, "stripEnabled": stripEnabled, "activeId": "a",
      "tabs": [["id": "a", "name": "First"], ["id": "b", "name": "Second"]],
      "account": ["kind": "avatar", "initial": "T"],
    ]
  }

  private func tabs(_ row: Row) -> [NSView] {
    descendants(of: row.strip).filter { "\(type(of: $0))" == "SwarmTabButton" }
  }

  func testAnIdenticalUpdateRedrawsNoControl() {
    guard let row = row(state()) else { return }
    let controls = [row.strip] + descendants(of: row.strip).filter {
      $0 is NSButton || "\(type(of: $0))".hasPrefix("SwarmTab")
    }
    XCTAssertFalse(controls.isEmpty)
    XCTAssertEqual(dirty(controls), [], "drawn once")
    let enabled = controls.compactMap { ($0 as? NSButton)?.isEnabled }
    row.messenger.call("update", state())
    XCTAssertEqual(dirty(controls), [])
    XCTAssertEqual(controls.compactMap { ($0 as? NSButton)?.isEnabled }, enabled)
    withExtendedLifetime(row.titlebar) {}
  }

  private func holdCommand(_ row: Row, _ held: Bool) {
    let event = NSEvent.keyEvent(with: .flagsChanged, location: .zero, modifierFlags: held ? .command : [],
      timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: row.window.windowNumber, context: nil,
      characters: "", charactersIgnoringModifiers: "", isARepeat: false, keyCode: 55)!
    NSApp.sendEvent(event)
  }

  // The tabs' ⌘1… hints teach the menu shortcuts, so they follow the menus (`enabled`), not the row,
  // which stays live over Settings while the shortcuts are off.
  func testShortcutHintsFollowTheMenusNotTheRow() {
    guard let row = row(state()) else { return }
    holdCommand(row, true)
    XCTAssertEqual(dirty(tabs(row)).count, 2, "Command shows each tab's hint")
    holdCommand(row, false)
    row.messenger.call("update", state(enabled: false, stripEnabled: true))
    flush(row)
    holdCommand(row, true)
    XCTAssertEqual(dirty(tabs(row)), [], "over Settings the shortcuts are off: no hints")
    holdCommand(row, false)
    withExtendedLifetime(row.titlebar) {}
  }

  /// The strongest ink a view draws, from 0 to 1.
  private func ink(_ view: NSView) -> CGFloat {
    guard let rep = view.bitmapImageRepForCachingDisplay(in: view.bounds) else { return 0 }
    view.cacheDisplay(in: view.bounds, to: rep)
    var strongest: CGFloat = 0
    for y in 0..<rep.pixelsHigh {
      for x in 0..<rep.pixelsWide { strongest = max(strongest, rep.colorAt(x: x, y: y)?.alphaComponent ?? 0) }
    }
    return strongest
  }

  // The tab's × draws at rest with the ink it has pressed (AppIcons.closeInk in Flutter).
  func testCloseMarkIsFullInkAtRest() {
    guard let row = row(state()),
          let close = descendants(of: row.strip).first(where: {
            "\(type(of: $0))" == "SwarmPlainIconButton" && "\(type(of: $0.superview!))" == "SwarmTabButton"
          }) as? NSButton else { return XCTFail("no tab ×") }
    close.isHidden = false
    let resting = ink(close)
    close.highlight(true)
    let pressed = ink(close)
    XCTAssertGreaterThan(pressed, 0)
    XCTAssertEqual(resting, pressed, accuracy: 0.02)
    XCTAssertEqual(HarnessControlSymbols.closeInk, 1)
    withExtendedLifetime(row.titlebar) {}
  }
}

/// A press on a web view gives it the keyboard; a press on Flutter's input takes it back (#6414).
/// Nothing here needs AppKit to hand a press to a view, which a background session never does.
final class WebViewKeyboardTests: XCTestCase {
  /// The page as the app's window met it: a press on it took no keyboard by itself.
  private final class Page: WKWebView {
    override func mouseDown(with event: NSEvent) {}
    override func rightMouseDown(with event: NSEvent) {}
    override func otherMouseDown(with event: NSEvent) {}
  }

  /// Flutter's text input as a terminal or box holds it.
  private final class FlutterInput: NSView {
    override var acceptsFirstResponder: Bool { true }
  }

  /// Flutter's view, holding the page as the engine lays it in. Where Flutter draws over the page (a
  /// menu, a dialog) its hit test answers with itself, as the engine's ignore regions make it.
  private final class FlutterView: NSView {
    var drawnOver: NSRect?
    override var acceptsFirstResponder: Bool { false }
    override func mouseDown(with event: NSEvent) {}
    override func hitTest(_ point: NSPoint) -> NSView? {
      if let drawnOver, drawnOver.contains(convert(point, from: superview)) { return self }
      return super.hitTest(point)
    }
  }

  private struct Rig {
    let window: MainFlutterWindow
    let page: Page
    let input: FlutterInput
    let flutter: FlutterView
  }

  private func rig() -> Rig {
    let window = MainFlutterWindow(contentRect: NSRect(x: 0, y: 0, width: 800, height: 400),
      styleMask: [.titled, .resizable], backing: .buffered, defer: false)
    let content = NSView(frame: NSRect(x: 0, y: 0, width: 800, height: 400))
    window.contentView = content
    let input = FlutterInput(frame: NSRect(x: 0, y: 0, width: 400, height: 400))
    let page = Page(frame: NSRect(x: 400, y: 0, width: 400, height: 400))
    let flutter = FlutterView(frame: content.bounds)
    flutter.addSubview(input)
    flutter.addSubview(page)
    content.addSubview(flutter)
    // desktop_drop's drop target: a bare view over the whole window that every press hit-tests to.
    content.addSubview(NSView(frame: content.bounds))
    window.makeFirstResponder(input)
    return Rig(window: window, page: page, input: input, flutter: flutter)
  }

  private func press(_ rig: Rig, at point: NSPoint, _ type: NSEvent.EventType = .leftMouseDown) {
    let event = NSEvent.mouseEvent(with: type, location: point, modifierFlags: [], timestamp: 0,
      windowNumber: rig.window.windowNumber, context: nil, eventNumber: 0, clickCount: 1, pressure: 1)!
    rig.window.sendEvent(event)
  }

  private func key(_ characters: String, _ code: UInt16, _ flags: NSEvent.ModifierFlags = []) -> NSEvent {
    NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: flags, timestamp: 0, windowNumber: 0,
      context: nil, characters: characters, charactersIgnoringModifiers: characters, isARepeat: false,
      keyCode: code)!
  }

  func testAPressOnThePageGivesItTheKeyboard() {
    let rig = rig()
    press(rig, at: NSPoint(x: 600, y: 200))
    XCTAssertTrue(MainFlutterWindow.pageHolds(rig.window.firstResponder), "the page has the keyboard, not Flutter's input")
  }

  func testARightOrMiddlePressOnThePageGivesItTheKeyboardToo() {
    for type in [NSEvent.EventType.rightMouseDown, .otherMouseDown] {
      let rig = rig()
      press(rig, at: NSPoint(x: 600, y: 200), type)
      XCTAssertTrue(MainFlutterWindow.pageHolds(rig.window.firstResponder), "\(type)")
    }
  }

  func testFlutterTakesItBackWhenATerminalShowsItsInput() {
    let rig = rig()
    press(rig, at: NSPoint(x: 600, y: 200))
    // Flutter's show, at a click into a terminal or box.
    XCTAssertTrue(rig.window.makeFirstResponder(rig.input))
    XCTAssertTrue(rig.window.firstResponder === rig.input)
  }

  func testAPressOnFlutterDrawnOverThePageLeavesTheKeyboard() {
    let rig = rig()
    rig.flutter.drawnOver = NSRect(x: 500, y: 100, width: 200, height: 200)
    press(rig, at: NSPoint(x: 600, y: 200))
    XCTAssertTrue(rig.window.firstResponder === rig.input, "the press was on the menu, not the page")
  }

  func testAPressOnThePageThatHasTheKeyboardLeavesItThere() {
    let rig = rig()
    press(rig, at: NSPoint(x: 600, y: 200))
    let holder = rig.window.firstResponder
    press(rig, at: NSPoint(x: 650, y: 250))
    XCTAssertTrue(rig.window.firstResponder === holder)
  }

  /// Keys the page leaves unhandled: none types into the terminal or goes to Flutter.
  func testKeysThePageLeavesNeverTypeIntoTheTerminal() {
    let rig = rig()
    press(rig, at: NSPoint(x: 600, y: 200))
    let holder = rig.window.firstResponder
    for (name, event) in [
      ("a", key("a", 0)), ("Esc", key("\u{1b}", 53)), ("Enter", key("\r", 36)),
      ("Ctrl+C", key("\u{3}", 8, .control)), ("Tab", key("\t", 48)),
    ] {
      XCTAssertEqual(PageKeyRoute.of(event, holder: holder), .drop, name)
    }
    // Flutter would never see their release: they go to the menu bar, whose items act on the page.
    for (name, event) in [
      ("Cmd+W", key("w", 13, .command)), ("Cmd+Z", key("z", 6, .command)),
      ("Ctrl+Cmd+F", key("f", 3, [.control, .command])),
      ("Cmd+Left", key(String(Character(UnicodeScalar(NSLeftArrowFunctionKey)!)), 123, .command)),
    ] {
      XCTAssertEqual(PageKeyRoute.of(event, holder: holder), .menu, name)
    }
  }

  /// Cmd+V read as the menu reads it, by the key: a Russian layout's "м" key is still paste.
  func testPasteIsFoundByItsKeyOnAnyLayout() {
    let rig = rig()
    press(rig, at: NSPoint(x: 600, y: 200))
    let russian = NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: .command, timestamp: 0,
      windowNumber: 0, context: nil, characters: "м", charactersIgnoringModifiers: "м", isARepeat: false,
      keyCode: 9)!
    XCTAssertEqual(PageKeyRoute.of(russian, holder: rig.window.firstResponder), .page(#selector(NSText.paste(_:))))
  }

  func testCopyCutPasteAndSelectAllGoToThePage() {
    let rig = rig()
    press(rig, at: NSPoint(x: 600, y: 200))
    let holder = rig.window.firstResponder
    XCTAssertEqual(PageKeyRoute.of(key("v", 9, .command), holder: holder), .page(#selector(NSText.paste(_:))))
    XCTAssertEqual(PageKeyRoute.of(key("c", 8, .command), holder: holder), .page(#selector(NSText.copy(_:))))
    XCTAssertEqual(PageKeyRoute.of(key("x", 7, .command), holder: holder), .page(#selector(NSText.cut(_:))))
    XCTAssertEqual(PageKeyRoute.of(key("a", 0, .command), holder: holder), .page(#selector(NSText.selectAll(_:))))
  }

  /// A window with no web view at all: every key is Flutter's, Cmd+V and Cmd+C among them.
  func testWithNoWebViewEveryKeyIsFlutters() {
    let window = MainFlutterWindow(contentRect: NSRect(x: 0, y: 0, width: 400, height: 400),
      styleMask: [.titled], backing: .buffered, defer: false)
    let input = FlutterInput(frame: NSRect(x: 0, y: 0, width: 400, height: 400))
    window.contentView = NSView(frame: NSRect(x: 0, y: 0, width: 400, height: 400))
    window.contentView!.addSubview(input)
    for holder in [input, window.contentView!, nil] as [NSResponder?] {
      if let holder { window.makeFirstResponder(holder) }
      for event in [key("v", 9, .command), key("c", 8, .command), key("a", 0), key("\u{1b}", 53)] {
        XCTAssertEqual(PageKeyRoute.of(event, holder: holder), .flutter)
      }
    }
  }

  /// With Flutter's input holding the keyboard, every key is Flutter's, as before.
  func testWithTheTerminalHoldingTheKeyboardEveryKeyIsFlutters() {
    let rig = rig()
    for event in [key("a", 0), key("\u{1b}", 53), key("v", 9, .command), key("\u{3}", 8, .control)] {
      XCTAssertEqual(PageKeyRoute.of(event, holder: rig.window.firstResponder), .flutter)
    }
  }
}
