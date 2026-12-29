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
    /// The Edit actions the page was sent, by name.
    var edits: [String] = []
    /// The releases the page saw, by key code.
    var releases: [UInt16] = []
    override func keyUp(with event: NSEvent) { releases.append(event.keyCode) }
    override func mouseDown(with event: NSEvent) {}
    override func rightMouseDown(with event: NSEvent) {}
    override func otherMouseDown(with event: NSEvent) {}
    @objc func paste(_ sender: Any?) { edits.append("paste") }
    @objc func copy(_ sender: Any?) { edits.append("copy") }
    // A page with something chosen: Copy is on.
    override func validateUserInterfaceItem(_ item: NSValidatedUserInterfaceItem) -> Bool { true }
  }

  /// A page as WebKit runs one (WebViewImpl): it takes a Cmd or Ctrl chord as a key equivalent and asks the page;
  /// one the page leaves it sends again through NSApp ([resend]), and only that sent-again event goes up the
  /// responder chain.
  private final class WebKitPage: WKWebView {
    var resend: (NSEvent) -> Void = { _ in }
    /// The keys the page's own script takes, by key code.
    var takes: Set<UInt16> = []
    /// Each key the page was asked about.
    var asked: [UInt16] = []
    /// The Edit actions the page was sent, by name.
    var edits: [String] = []
    private var resending: NSEvent?
    override func mouseDown(with event: NSEvent) {}
    @objc func paste(_ sender: Any?) { edits.append("paste") }
    override func performKeyEquivalent(with event: NSEvent) -> Bool {
      if resending === event { return false }
      ask(event)
      return true
    }
    override func keyDown(with event: NSEvent) {
      if resending === event { return nextResponder?.keyDown(with: event) ?? () }
      ask(event)
    }
    private func ask(_ event: NSEvent) {
      asked.append(event.keyCode)
      guard !takes.contains(event.keyCode) else { return }
      resending = event
      resend(event)
      resending = nil
    }
  }

  /// The window as the person's front window.
  private final class KeyWindow: MainFlutterWindow {
    override var isKeyWindow: Bool { true }
  }

  /// A content view counted from the top, as Flutter's own view is.
  private final class TopDown: NSView {
    override var isFlipped: Bool { true }
  }

  /// Flutter's text input as a terminal or box holds it: an NSTextView of Flutter's, as the engine's is.
  private final class FlutterInput: NSTextView {
    /// What reached it: the keys by code, and paste.
    var got: [String] = []
    override func keyDown(with event: NSEvent) { got.append("key \(event.keyCode)") }
    override func paste(_ sender: Any?) { got.append("paste") }
  }

  /// Flutter's view, holding the page as the engine lays it in. Where Flutter draws over the page (a
  /// menu, a dialog) its hit test answers with itself, as the engine's ignore regions make it.
  /// It takes the keyboard as the engine's does, at its text input's clearClient and hide.
  private final class FlutterView: NSView {
    var drawnOver: NSRect?
    var topDown = false
    override var isFlipped: Bool { topDown }
    override var acceptsFirstResponder: Bool { true }
    override func mouseDown(with event: NSEvent) {}
    override func hitTest(_ point: NSPoint) -> NSView? {
      if let drawnOver, drawnOver.contains(convert(point, from: superview)) { return self }
      return super.hitTest(point)
    }
  }

  /// The app menu's own items (Quit, Hide Others), each fired by name.
  private final class AppMenu: NSObject {
    var fired: [String] = []
    @objc func quit(_ sender: Any?) { fired.append("quit") }
    @objc func hideOthers(_ sender: Any?) { fired.append("hideOthers") }
    @objc func hide(_ sender: Any?) { fired.append("hide") }

    /// Puts the app menu first in [bar], as the nib has it.
    func install(in bar: NSMenu) {
      let menu = NSMenu(title: "Harness")
      for (title, action, key, mods) in [("Quit", #selector(quit(_:)), "q", NSEvent.ModifierFlags.command),
                                         ("Hide Others", #selector(hideOthers(_:)), "h", [.command, .option]),
                                         ("Hide", #selector(hide(_:)), "h", .command)] {
        let item = NSMenuItem(title: title, action: action, keyEquivalent: key)
        item.keyEquivalentModifierMask = mods
        item.target = self
        menu.addItem(item)
      }
      let top = NSMenuItem(title: "Harness", action: nil, keyEquivalent: "")
      top.submenu = menu
      bar.insertItem(top, at: 0)
      // A later menu's own item: File's Close.
      let file = NSMenu(title: "File")
      let close = NSMenuItem(title: "Close", action: #selector(close(_:)), keyEquivalent: "w")
      close.target = self
      file.addItem(close)
      let fileTop = NSMenuItem(title: "File", action: nil, keyEquivalent: "")
      fileTop.submenu = file
      bar.insertItem(fileTop, at: 1)
    }

    @objc func close(_ sender: Any?) { fired.append("close") }
  }

  private final class Rig {
    let window: MainFlutterWindow
    let page: Page
    let input: FlutterInput
    let flutter: FlutterView
    /// Each pageKeyboard told to Dart.
    var reports: [[String: Double]] = []
    /// Each command the keymap ran, as keymapCommand.
    var commands: [String] = []

    init(window: MainFlutterWindow, page: Page, input: FlutterInput, flutter: FlutterView) {
      self.window = window
      self.page = page
      self.input = input
      self.flutter = flutter
    }
  }

  /// The page sits in the window's lower right, 300 points high in a 400-point window: Dart reads it from the top.
  /// [content] and [topDown] (Flutter's view counted from the top) lay it out as either view may be.
  private func rig(
    window: MainFlutterWindow = MainFlutterWindow(contentRect: NSRect(x: 0, y: 0, width: 800, height: 400),
      styleMask: [.titled, .resizable], backing: .buffered, defer: false),
    content: NSView = NSView(), topDown: Bool = false
  ) -> Rig {
    content.frame = NSRect(x: 0, y: 0, width: 800, height: 400)
    window.contentView = content
    let input = FlutterInput(frame: NSRect(x: 0, y: 0, width: 400, height: 400))
    let page = Page(frame: NSRect(x: 400, y: topDown ? 100 : 0, width: 400, height: 300))
    let flutter = FlutterView(frame: content.bounds)
    flutter.topDown = topDown
    flutter.addSubview(input)
    flutter.addSubview(page)
    content.addSubview(flutter)
    // desktop_drop's drop target: a bare view over the whole window that every press hit-tests to.
    content.addSubview(NSView(frame: content.bounds))
    // The stand-ins are Flutter's classes here, as the engine's view and text input are in the app.
    window.flutterBundle = Bundle(for: FlutterView.self)
    window.makeFirstResponder(input)
    let rig = Rig(window: window, page: page, input: input, flutter: flutter)
    window.pageKeyboardReporter = { [unowned rig] in rig.reports.append($0) }
    // Not the app's own menu bar and keymap, which the test host has.
    window.menuBar = { nil }
    return rig
  }

  /// A person's own keymap as Dart sends it: ⌘H (Hide's chord) bound, the sequence ⌘K G, the chord ⌃B, the
  /// terminal's find on the sequence ⌘K F, and ⌘F bound only in a terminal.
  private func bindKeys(_ rig: Rig) {
    func row(_ keys: [String], _ command: String) -> [String: Any] {
      ["keys": keys, "command": command, "hint": "", "repeatable": false]
    }
    let map = HarnessNativeKeymap(["version": 1, "contexts": [
      "workspace": [row(["cmd+h"], "test.own"), row(["cmd+k", "g"], "test.sequence"), row(["ctrl+b"], "test.chord"),
                    row(["cmd+k", "f"], "terminal.find")],
      "terminal": [row(["cmd+f"], "terminal.find")],
      "picker": [[String: Any]](), "project": [[String: Any]](),
    ]])!
    install(map, rig)
  }

  /// The app's own default keymap, as Dart sends it (test/keymap_native_test.dart keeps the file so).
  /// [adding] a person's own workspace bindings, keys to command.
  private func bindDefaults(_ rig: Rig, adding: [String: String] = [:]) throws {
    let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
      .appendingPathComponent("keymap_defaults.json")
    var payload = try XCTUnwrap(try JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? [String: Any])
    var contexts = try XCTUnwrap(payload["contexts"] as? [String: Any])
    let workspace = try XCTUnwrap(contexts["workspace"] as? [[String: Any]])
    contexts["workspace"] = workspace + adding.map { keys, command in
      ["keys": [keys], "command": command, "hint": "", "repeatable": false] as [String: Any]
    }
    payload["contexts"] = contexts
    install(try XCTUnwrap(HarnessNativeKeymap(payload)), rig)
  }

  private func install(_ map: HarnessNativeKeymap, _ rig: Rig) {
    let menu = HarnessKeymapMenu(title: "Main")
    menu.update(map, window: rig.window)
    menu.dispatchViewerCommand = { [unowned rig] in rig.commands.append($0); return true }
    rig.window.menuBar = { menu }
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

  /// Dart hears which page took the keyboard, by its frame in Flutter's view from the top left.
  func testAPressOnThePageIsToldToDart() {
    let rig = rig()
    press(rig, at: NSPoint(x: 600, y: 200))
    XCTAssertEqual(rig.reports, [["x": 400, "y": 100, "width": 400, "height": 300]])
  }

  /// A page's own script (focus(), autofocus, a load) takes no keyboard: WebKit asks the window for it.
  func testAPageItselfCannotTakeTheKeyboard() {
    let rig = rig()
    XCTAssertFalse(rig.window.makeFirstResponder(rig.page))
    XCTAssertTrue(rig.window.firstResponder === rig.input, "the terminal keeps the keyboard")
    XCTAssertEqual(rig.reports, [])
  }

  /// The engine's clearClient and hide hand the keyboard to Flutter's view; a page that has it keeps it.
  func testFlutterLettingGoOfItsInputLeavesThePageTheKeyboard() {
    let rig = rig()
    press(rig, at: NSPoint(x: 600, y: 200))
    XCTAssertFalse(rig.window.makeFirstResponder(rig.flutter))
    XCTAssertTrue(MainFlutterWindow.pageHolds(rig.window.firstResponder))
  }

  /// With Flutter's input holding the keyboard, the engine moves it to its view as before.
  func testFlutterLettingGoOfItsInputWithNoPageGoesToItsView() {
    let rig = rig()
    XCTAssertTrue(rig.window.makeFirstResponder(rig.flutter))
    XCTAssertTrue(rig.window.firstResponder === rig.flutter)
  }

  /// Dart's focusPage, when its focus comes back to a page's pane (a menu or a dialog closed): the page whose
  /// frame it names, of two, takes the keyboard; Dart has its answer and hears nothing more.
  func testDartGivesTheKeyboardToThePageItNames() {
    let rig = rig()
    let other = Page(frame: NSRect(x: 0, y: 0, width: 400, height: 300))
    rig.flutter.addSubview(other)
    XCTAssertTrue(rig.window.focusPage(NSRect(x: 400, y: 100, width: 400, height: 300)))
    XCTAssertTrue(rig.window.firstResponder === rig.page)
    XCTAssertTrue(rig.window.focusPage(NSRect(x: 0, y: 100, width: 400, height: 300)))
    XCTAssertTrue(rig.window.firstResponder === other)
    XCTAssertEqual(rig.reports, [], "Dart asked: each answer is its own reply")
  }

  /// A field in a page: WebKit gives it the keys inside the page that has them.
  private final class PageField: NSView {
    override var acceptsFirstResponder: Bool { true }
  }

  /// A held pane key: one repeat moves the frame onto the page (focusPage), the next off it (releasePage). Told of
  /// the grant as of a press, Dart put the frame back on the page while the release gave the keys to Flutter's view:
  /// the frame on the page, letters to nobody (#6414). Only a press is told.
  func testFocusPagesGrantIsNotToldToDart() {
    let rig = rig()
    let field = PageField(frame: NSRect(x: 10, y: 10, width: 100, height: 20))
    rig.page.addSubview(field)
    XCTAssertTrue(rig.window.focusPage(NSRect(x: 400, y: 100, width: 400, height: 300)))
    // The page's own word: WebKit moves the keys to its field.
    XCTAssertTrue(rig.window.makeFirstResponder(field))
    XCTAssertTrue(rig.window.releasePage())
    XCTAssertTrue(rig.window.firstResponder === rig.flutter, "Flutter's view has the keys")
    XCTAssertEqual(rig.reports, [], "Dart asked for the page and has its answer")
    press(rig, at: NSPoint(x: 600, y: 200))
    XCTAssertEqual(rig.reports, [["x": 400, "y": 100, "width": 400, "height": 300]], "a press is told")
  }

  /// A page hidden (another tab's) or covered (by a zoomed pane Flutter draws, or another page) takes nothing.
  func testDartCannotGiveTheKeyboardToAHiddenOrCoveredPage() {
    let rig = rig()
    let other = Page(frame: NSRect(x: 0, y: 0, width: 400, height: 300))
    rig.flutter.addSubview(other)
    other.isHidden = true
    XCTAssertFalse(rig.window.focusPage(NSRect(x: 0, y: 100, width: 400, height: 300)), "hidden")
    rig.flutter.drawnOver = NSRect(x: 400, y: 0, width: 400, height: 300)
    XCTAssertFalse(rig.window.focusPage(NSRect(x: 400, y: 100, width: 400, height: 300)), "under a zoomed pane")
    rig.flutter.drawnOver = nil
    let cover = Page(frame: NSRect(x: 500, y: 50, width: 200, height: 200))
    rig.flutter.addSubview(cover)
    XCTAssertFalse(rig.window.focusPage(NSRect(x: 400, y: 100, width: 400, height: 300)), "under another page")
    XCTAssertTrue(rig.window.firstResponder === rig.input, "the terminal keeps the keyboard")
    XCTAssertEqual(rig.reports, [])
    XCTAssertTrue(rig.window.focusPage(NSRect(x: 500, y: 150, width: 200, height: 200)), "the page on top")
    XCTAssertTrue(rig.window.firstResponder === cover)
  }

  /// focusPage's rectangle as the channel brings it; anything else names no page.
  func testFocusPageReadsTheRectangleDartSends() {
    XCTAssertEqual(MainFlutterWindow.pageRect(["x": 1, "y": 2.5, "width": 3, "height": 4]),
                   NSRect(x: 1, y: 2.5, width: 3, height: 4))
    XCTAssertNil(MainFlutterWindow.pageRect(["x": 1, "y": 2, "width": 3]))
    XCTAssertNil(MainFlutterWindow.pageRect(["x": 1, "y": 2, "width": 0, "height": 4]))
    XCTAssertNil(MainFlutterWindow.pageRect(["x": "1", "y": 2, "width": 3, "height": 4]))
    XCTAssertNil(MainFlutterWindow.pageRect(nil))
  }

  /// Dart's releasePage, when its focus leaves a page's pane for one with no text input (a Finder tile, a menu of
  /// buttons, the page's pane closed, another tab): the keys go back to Flutter's view.
  func testDartReleasesThePageToFlutter() {
    let rig = rig()
    press(rig, at: NSPoint(x: 600, y: 200))
    XCTAssertTrue(rig.window.releasePage())
    XCTAssertTrue(rig.window.firstResponder === rig.flutter, "Flutter's view has the keys")
  }

  /// Dart's releasePage for its ask (in flight when Dart's focus left the page): the page focusPage last gave the
  /// keys to lets go, wherever a re-lay moved it since. Another page a press gave them to since keeps them.
  func testDartReleasesThePageItAskedForAlone() {
    let rig = rig()
    let other = Page(frame: NSRect(x: 0, y: 0, width: 400, height: 300))
    rig.flutter.addSubview(other)
    XCTAssertTrue(rig.window.focusPage(NSRect(x: 400, y: 100, width: 400, height: 300)))
    // A resize lays the pane out anew before the release lands.
    rig.page.frame = NSRect(x: 410, y: 0, width: 390, height: 300)
    XCTAssertTrue(rig.window.releasePage(asked: true), "the page asked for, moved")
    XCTAssertTrue(rig.window.firstResponder === rig.flutter, "Flutter's view has the keys")
    XCTAssertTrue(rig.window.focusPage(NSRect(x: 410, y: 100, width: 390, height: 300)))
    press(rig, at: NSPoint(x: 200, y: 150))
    XCTAssertTrue(rig.window.firstResponder === other, "a press gave the other page the keys")
    XCTAssertFalse(rig.window.releasePage(asked: true), "not the page asked for")
    XCTAssertTrue(rig.window.firstResponder === other, "the other page keeps the keys")
  }

  /// A refused ask asks for no page: its release leaves the page an earlier ask gave the keys to, which has them still
  /// or again by a press.
  func testAReleaseForARefusedAskFreesNoPage() {
    let rig = rig()
    let hidden = Page(frame: NSRect(x: 0, y: 0, width: 400, height: 300))
    hidden.isHidden = true
    rig.flutter.addSubview(hidden)
    XCTAssertTrue(rig.window.focusPage(NSRect(x: 400, y: 100, width: 400, height: 300)))
    XCTAssertFalse(rig.window.focusPage(NSRect(x: 0, y: 100, width: 400, height: 300)), "refused")
    XCTAssertFalse(rig.window.releasePage(asked: true), "the refused ask's release")
    XCTAssertTrue(rig.window.firstResponder === rig.page, "the page keeps the keys")
    XCTAssertTrue(rig.window.releasePage())
    XCTAssertTrue(rig.window.focusPage(NSRect(x: 400, y: 100, width: 400, height: 300)))
    XCTAssertTrue(rig.window.releasePage())
    XCTAssertFalse(rig.window.focusPage(NSRect(x: 0, y: 100, width: 400, height: 300)), "refused")
    // The person presses the page before the refused ask's release lands.
    press(rig, at: NSPoint(x: 600, y: 200))
    XCTAssertFalse(rig.window.releasePage(asked: true), "a press since")
    XCTAssertTrue(rig.window.firstResponder === rig.page, "the pressed page keeps the keys")
    XCTAssertTrue(rig.window.releasePage())
    // The page asked for, pressed while it has the keys and its ask's release is on the way.
    XCTAssertTrue(rig.window.focusPage(NSRect(x: 400, y: 100, width: 400, height: 300)))
    press(rig, at: NSPoint(x: 600, y: 200))
    XCTAssertFalse(rig.window.releasePage(asked: true), "a press on the page asked for")
    XCTAssertTrue(rig.window.firstResponder === rig.page, "the pressed page keeps the keys")
  }

  /// With no page holding the keys, releasePage leaves them where they are.
  func testReleasePageWithNoPageDoesNothing() {
    let rig = rig()
    XCTAssertFalse(rig.window.releasePage())
    XCTAssertTrue(rig.window.firstResponder === rig.input, "the terminal keeps the keyboard")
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
    for (name, event) in [
      ("a", key("a", 0)), ("Esc", key("\u{1b}", 53)), ("Enter", key("\r", 36)),
      ("Ctrl+C", key("\u{3}", 8, .control)), ("Tab", key("\t", 48)),
    ] {
      XCTAssertEqual(rig.window.pageKeyRoute(event, ahead: false), .drop, name)
    }
    // Flutter would never see their release: they go to the menu bar, whose items act on the page.
    for (name, event) in [
      ("Cmd+W", key("w", 13, .command)), ("Cmd+Z", key("z", 6, .command)),
      ("Ctrl+Cmd+F", key("f", 3, [.control, .command])),
      ("Cmd+Left", key(String(Character(UnicodeScalar(NSLeftArrowFunctionKey)!)), 123, .command)),
    ] {
      XCTAssertEqual(rig.window.pageKeyRoute(event, ahead: false), .menu, name)
    }
  }

  /// Cmd+V read as the menu reads it, by the key: a Russian layout's "м" key is still paste.
  func testPasteIsFoundByItsKeyOnAnyLayout() {
    let rig = rig()
    press(rig, at: NSPoint(x: 600, y: 200))
    let russian = NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: .command, timestamp: 0,
      windowNumber: 0, context: nil, characters: "м", charactersIgnoringModifiers: "м", isARepeat: false,
      keyCode: 9)!
    XCTAssertEqual(rig.window.pageKeyRoute(russian, ahead: false), .page(#selector(NSText.paste(_:))))
  }

  func testCopyCutPasteAndSelectAllGoToThePage() {
    let rig = rig()
    press(rig, at: NSPoint(x: 600, y: 200))
    XCTAssertEqual(rig.window.pageKeyRoute(key("v", 9, .command), ahead: false), .page(#selector(NSText.paste(_:))))
    XCTAssertEqual(rig.window.pageKeyRoute(key("c", 8, .command), ahead: false), .page(#selector(NSText.copy(_:))))
    XCTAssertEqual(rig.window.pageKeyRoute(key("x", 7, .command), ahead: false), .page(#selector(NSText.cut(_:))))
    XCTAssertEqual(rig.window.pageKeyRoute(key("a", 0, .command), ahead: false), .page(#selector(NSText.selectAll(_:))))
  }

  /// A window with no web view at all: every key is Flutter's, Cmd+V and Cmd+C among them, and the keymap's.
  func testWithNoWebViewEveryKeyIsFlutters() {
    let rig = rig()
    rig.page.removeFromSuperview()
    bindKeys(rig)
    for holder in [rig.input, rig.window.contentView!, nil] as [NSResponder?] {
      rig.window.makeFirstResponder(holder)
      for event in [key("v", 9, .command), key("c", 8, .command), key("a", 0), key("\u{1b}", 53),
                    key("h", 4, .command), key("\u{2}", 11, .control)] {
        XCTAssertEqual(rig.window.pageKeyRoute(event, ahead: true), .flutter)
        XCTAssertEqual(rig.window.pageKeyRoute(event, ahead: false), .flutter)
      }
    }
    XCTAssertEqual(rig.commands, [])
  }

  /// A chord the person bound runs its command before the page sees it, and before the menu bar's own (Hide).
  func testABoundCmdChordFromAPageRunsBeforeThePageAndTheMenu() {
    let rig = rig()
    press(rig, at: NSPoint(x: 600, y: 200))
    bindKeys(rig)
    XCTAssertTrue(rig.window.performKeyEquivalent(with: key("h", 4, .command)))
    XCTAssertEqual(rig.commands, ["test.own"])
  }

  /// From a page the keymap is the workspace's, the app's defaults: its ⌘F, ⌘G and ⇧⌘G are the terminal's find,
  /// which a page's pane has none of, so they are the page's (its own find), then the menu bar's, whose Find rows
  /// are off there. Its ⌘O and ⇧⌘T are still Harness's.
  func testFromAPageTheKeymapIsTheWorkspaces() throws {
    let rig = rig()
    press(rig, at: NSPoint(x: 600, y: 200))
    try bindDefaults(rig)
    for (name, event) in [("⌘F", key("f", 3, .command)), ("⌘G", key("g", 5, .command)),
                          ("⇧⌘G", key("G", 5, [.command, .shift]))] {
      XCTAssertEqual(rig.window.pageKeyRoute(event, ahead: true), .onward, name)
      XCTAssertEqual(rig.window.pageKeyRoute(event, ahead: false), .menu, name)
    }
    XCTAssertEqual(rig.commands, [])
    XCTAssertEqual(rig.window.pageKeyRoute(key("o", 31, .command), ahead: true), .keymap)
    XCTAssertEqual(rig.commands, ["agent.open"])
    // ⇧⌘T, New Terminal, is Harness's own: it runs before the page.
    XCTAssertEqual(rig.window.pageKeyRoute(key("T", 17, [.command, .shift]), ahead: true), .keymap)
    XCTAssertEqual(rig.commands, ["agent.open", "terminal.new"])
  }

  /// A sequence that ends in the terminal's find ends there from a page: its last stroke is eaten, never typed
  /// into the page.
  func testASequenceEndingInTheTerminalsFindTypesNothingIntoThePage() {
    let rig = rig()
    press(rig, at: NSPoint(x: 600, y: 200))
    bindKeys(rig)
    XCTAssertTrue(rig.window.performKeyEquivalent(with: key("k", 40, .command)))
    XCTAssertEqual(rig.window.pageKeyRoute(key("f", 3), ahead: true), .keymap, "F typed into the page")
    XCTAssertEqual(rig.commands, [])
    // F's release is the keymap's too: the page never saw its press.
    rig.window.sendEvent(release("f", 3))
    // The sequence ended: the next G is the page's, its release too.
    XCTAssertEqual(rig.window.pageKeyRoute(key("g", 5), ahead: true), .onward)
    rig.window.sendEvent(release("g", 5))
    XCTAssertEqual(rig.page.releases, [5], "F's release reached the page")
  }

  private func release(_ characters: String, _ code: UInt16) -> NSEvent {
    NSEvent.keyEvent(with: .keyUp, location: .zero, modifierFlags: [], timestamp: 0, windowNumber: 0, context: nil,
      characters: characters, charactersIgnoringModifiers: characters, isARepeat: false, keyCode: code)!
  }

  /// ⌘ and ⇧⌘ arrows move in a page's text field first, as a Flutter field keeps its own; Harness moves the pane
  /// with them when the page leaves them.
  func testCmdArrowsFromAPageAreThePagesFirst() throws {
    let rig = rig()
    press(rig, at: NSPoint(x: 600, y: 200))
    try bindDefaults(rig)
    let arrows: [(String, UInt16, String, String)] = [
      ("\u{F702}", 123, "pane.focus_left", "pane.move_left"), ("\u{F703}", 124, "pane.focus_right", "pane.move_right"),
      ("\u{F700}", 126, "pane.focus_above", "pane.move_up"), ("\u{F701}", 125, "pane.focus_below", "pane.move_down"),
    ]
    for (arrow, code, focus, move) in arrows {
      let chords: [(NSEvent.ModifierFlags, String)] = [(.command, focus), ([.command, .shift], move)]
      for (flags, command) in chords {
        let event = key(arrow, code, flags.union([.numericPad, .function]))
        XCTAssertEqual(rig.window.pageKeyRoute(event, ahead: true), .onward, command)
        XCTAssertEqual(rig.commands, [], command)
        XCTAssertEqual(rig.window.pageKeyRoute(event, ahead: false), .keymap, command)
        XCTAssertEqual(rig.commands, [command])
        rig.commands = []
      }
    }
  }

  /// After a sequence's first chord its next stroke is the keymap's, a plain letter too, and not the page's.
  func testASequencesNextStrokeIsTheKeymapsPlainLetterToo() {
    let rig = rig()
    press(rig, at: NSPoint(x: 600, y: 200))
    bindKeys(rig)
    XCTAssertTrue(rig.window.performKeyEquivalent(with: key("k", 40, .command)))
    XCTAssertEqual(rig.commands, [])
    XCTAssertEqual(rig.window.pageKeyRoute(key("g", 5), ahead: true), .keymap)
    XCTAssertEqual(rig.commands, ["test.sequence"])
    // The sequence ended: the next G is the page's.
    XCTAssertEqual(rig.window.pageKeyRoute(key("g", 5), ahead: true), .onward)
    // A plain letter reaches the window's sendEvent, not its performKeyEquivalent: the keymap takes it there.
    XCTAssertTrue(rig.window.performKeyEquivalent(with: key("k", 40, .command)))
    rig.window.sendEvent(key("g", 5))
    XCTAssertEqual(rig.commands, ["test.sequence", "test.sequence"])
  }

  /// A sequence begun in a page ends when the keys leave it: a lone G back in the page is the page's.
  func testASequenceEndsWhenTheKeysLeaveThePage() {
    let rig = rig()
    press(rig, at: NSPoint(x: 600, y: 200))
    bindKeys(rig)
    XCTAssertTrue(rig.window.performKeyEquivalent(with: key("k", 40, .command)))
    // A click into the terminal: Flutter's show takes the keyboard.
    XCTAssertTrue(rig.window.makeFirstResponder(rig.input))
    press(rig, at: NSPoint(x: 600, y: 200))
    XCTAssertEqual(rig.window.pageKeyRoute(key("g", 5), ahead: true), .onward, "a lone G ran the sequence")
    XCTAssertEqual(rig.commands, [])
  }

  /// The same when Dart gives the keys back to Flutter's view, and when the window stops being the key window.
  func testASequenceEndsWhenThePageIsReleasedOrTheWindowResignsKey() {
    let rig = rig()
    press(rig, at: NSPoint(x: 600, y: 200))
    bindKeys(rig)
    XCTAssertTrue(rig.window.performKeyEquivalent(with: key("k", 40, .command)))
    XCTAssertTrue(rig.window.releasePage())
    press(rig, at: NSPoint(x: 600, y: 200))
    XCTAssertEqual(rig.window.pageKeyRoute(key("g", 5), ahead: true), .onward, "after releasePage")
    XCTAssertTrue(rig.window.performKeyEquivalent(with: key("k", 40, .command)))
    rig.window.resignKey()
    XCTAssertEqual(rig.window.pageKeyRoute(key("g", 5), ahead: true), .onward, "after resignKey")
    XCTAssertEqual(rig.commands, [])
  }

  /// ⌘H's command moves the keys before H comes up, so that release goes elsewhere: a later H typed in the page
  /// keeps its own release.
  func testAPressTheKeymapTookIsForgottenWhenTheKeysLeaveThePage() {
    let rig = rig()
    press(rig, at: NSPoint(x: 600, y: 200))
    bindKeys(rig)
    XCTAssertTrue(rig.window.performKeyEquivalent(with: key("h", 4, .command)))
    XCTAssertTrue(rig.window.makeFirstResponder(rig.input))
    press(rig, at: NSPoint(x: 600, y: 200))
    XCTAssertFalse(rig.window.keymapMenu!.releasesPageKey(4), "the page's H release is eaten")
  }

  /// The app menu's own items (Quit, Hide Others) run before a page, which could swallow them; a chord the person
  /// bound (⌘H) is still the keymap's first, and the rest the page's first.
  func testTheAppMenusOwnItemsRunBeforeThePage() throws {
    let rig = rig()
    press(rig, at: NSPoint(x: 600, y: 200))
    bindKeys(rig)
    let app = AppMenu()
    app.install(in: try XCTUnwrap(rig.window.keymapMenu))
    XCTAssertTrue(rig.window.performKeyEquivalent(with: key("q", 12, .command)))
    XCTAssertTrue(rig.window.performKeyEquivalent(with: NSEvent.keyEvent(with: .keyDown, location: .zero,
      modifierFlags: [.command, .option], timestamp: 0, windowNumber: 0, context: nil, characters: "˙",
      charactersIgnoringModifiers: "h", isARepeat: false, keyCode: 4)!))
    XCTAssertTrue(rig.window.performKeyEquivalent(with: key("h", 4, .command)))
    XCTAssertEqual(app.fired, ["quit", "hideOthers"])
    XCTAssertEqual(rig.commands, ["test.own"])
    XCTAssertEqual(rig.window.pageKeyRoute(key("w", 13, .command), ahead: true), .onward)
  }

  /// The page's frame reaches Dart from the top left whichever way its views count: the window's content or
  /// Flutter's own view from the top, as the engine's is.
  func testThePagesFrameIsFromTheTopLeftHoweverTheViewsCount() {
    for (name, rig) in [("content from the top", rig(content: TopDown())),
                        ("Flutter's view from the top", rig(topDown: true))] {
      press(rig, at: NSPoint(x: 600, y: 200))
      XCTAssertEqual(rig.reports, [["x": 400, "y": 100, "width": 400, "height": 300]], name)
      XCTAssertTrue(rig.window.makeFirstResponder(rig.input), name)
      XCTAssertTrue(rig.window.focusPage(NSRect(x: 400, y: 100, width: 400, height: 300)), name)
      XCTAssertTrue(rig.window.firstResponder === rig.page, name)
    }
  }

  /// Keys the page leaves reach Flutter's controller, which sends paste to the page, a Cmd chord to the menu bar,
  /// and drops the rest.
  func testKeysThePageLeavesAreSentOnByFluttersController() throws {
    let rig = rig()
    press(rig, at: NSPoint(x: 600, y: 200))
    bindKeys(rig)
    let app = AppMenu()
    app.install(in: try XCTUnwrap(rig.window.keymapMenu))
    // Not run: these keys never reach the engine.
    let engine = FlutterEngine(name: "page-keys", project: nil, allowHeadlessExecution: true)
    let controller = HarnessFlutterViewController(engine: engine, nibName: nil, bundle: nil)
    controller.view = NSView()
    rig.flutter.addSubview(controller.view)
    controller.keyDown(with: key("v", 9, .command))
    controller.keyDown(with: key("w", 13, .command))
    controller.keyDown(with: key("a", 0))
    XCTAssertEqual(rig.page.edits, ["paste"])
    XCTAssertEqual(app.fired, ["close"])
    XCTAssertEqual(rig.commands, [])
  }

  /// A WebKit-like page in Flutter's controller's view, as the engine lays a platform view, holding the keys, and how
  /// NSApp sends a key event to the key window: its key equivalents, the menu bar, then the event.
  private func webKitPage(_ rig: Rig) -> WebKitRig {
    // Not run: no key here reaches the engine.
    let engine = FlutterEngine(name: "page-keys", project: nil, allowHeadlessExecution: true)
    let controller = HarnessFlutterViewController(engine: engine, nibName: nil, bundle: nil)
    controller.view = NSView(frame: rig.flutter.bounds)
    rig.flutter.addSubview(controller.view)
    let page = WebKitPage(frame: NSRect(x: 400, y: 0, width: 400, height: 300))
    controller.view.addSubview(page)
    let send = { [unowned rig] (event: NSEvent) in
      if rig.window.performKeyEquivalent(with: event) || rig.window.menuBar()?.performKeyEquivalent(with: event) == true {
        return
      }
      rig.window.sendEvent(event)
    }
    page.resend = send
    press(rig, at: NSPoint(x: 600, y: 200))
    XCTAssertTrue(rig.window.firstResponder === page)
    return WebKitRig(page: page, send: send, controller: controller)
  }

  /// The controller is held here: its view's next responder does not keep it.
  private struct WebKitRig {
    let page: WebKitPage
    let send: (NSEvent) -> Void
    let controller: HarnessFlutterViewController
  }

  /// A key that leaves the pane is Harness's before the page, even a page that would take it, so nobody is stuck
  /// in a page: ⌘H ⌘J ⌘K ⌘L, the tabs' ⌘1…9, ⌥⌘← ⌥⌘→, ⌃Tab and ⌃⇧Tab, and ⇧⌘[ ⇧⌘] once a person binds them to
  /// the tabs.
  func testACmdKeyThatLeavesThePaneIsHarnessesBeforeThePage() throws {
    let rig = rig()
    try bindDefaults(rig, adding: ["cmd+shift+bracketleft": "test.tab_previous",
                                   "cmd+shift+bracketright": "test.tab_next"])
    let web = webKitPage(rig)
    let arrow: NSEvent.ModifierFlags = [.command, .option, .numericPad, .function]
    var chords: [(String, UInt16, NSEvent.ModifierFlags, String)] = [
      ("h", 4, .command, "pane.focus_left"), ("j", 38, .command, "pane.focus_below"),
      ("k", 40, .command, "pane.focus_above"), ("l", 37, .command, "pane.focus_right"),
      ("\u{F702}", 123, arrow, "swarm.previous"), ("\u{F703}", 124, arrow, "swarm.next"),
      ("{", 33, [.command, .shift], "test.tab_previous"), ("}", 30, [.command, .shift], "test.tab_next"),
      // The tab keys without Cmd: a page never hands Tab back, WebKit keeps it for its own focus moves.
      ("\t", 48, .control, "swarm.next"), ("\t", 48, [.control, .shift], "swarm.previous"),
    ]
    for (number, code) in zip(1...9, [18, 19, 20, 21, 23, 22, 26, 28, 25] as [UInt16]) {
      chords.append(("\(number)", code, .command, "swarm.select_\(number)"))
    }
    for (characters, code, flags, command) in chords {
      web.page.takes = [code]
      web.send(key(characters, code, flags))
      XCTAssertEqual(rig.commands, [command], command)
      XCTAssertEqual(web.page.asked, [], "\(command): the page was asked")
      rig.commands = []
      web.page.asked = []
    }
  }

  private final class Loads: NSObject, WKNavigationDelegate {
    var done = false
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { done = true }
  }

  private func spin(_ seconds: Double, until: () -> Bool = { false }) {
    let end = Date().addingTimeInterval(seconds)
    while Date() < end && !until() { RunLoop.main.run(until: Date().addingTimeInterval(0.02)) }
  }

  private func evaluate(_ page: WKWebView, _ script: String) -> String {
    var answer: String?
    page.evaluateJavaScript(script) { value, error in answer = "\(value ?? error ?? "nil")" }
    spin(5) { answer != nil }
    return answer ?? "timed out"
  }

  /// A real WebKit page holding the keys, its HTML loaded (no network), and how NSApp sends a key event to the key
  /// window: its key equivalents, the menu bar, then the event. A key the page leaves WebKit sends again through
  /// NSApp itself, which reaches only the key window: these tests use keys the page or Harness keeps.
  private func realPage(_ rig: Rig, _ html: String) -> (WKWebView, (NSEvent) -> Void) {
    let page = WKWebView(frame: NSRect(x: 400, y: 0, width: 400, height: 300))
    rig.flutter.addSubview(page)
    let loads = Loads()
    page.navigationDelegate = loads
    page.loadHTMLString(html, baseURL: nil)
    spin(20) { loads.done }
    XCTAssertTrue(loads.done, "the page loaded")
    press(rig, at: NSPoint(x: 600, y: 200))
    XCTAssertTrue(rig.window.firstResponder === page)
    let send = { [unowned rig] (event: NSEvent) in
      if !rig.window.performKeyEquivalent(with: event) && rig.window.menuBar()?.performKeyEquivalent(with: event) != true {
        rig.window.sendEvent(event)
      }
      self.spin(1.5)
    }
    return (page, send)
  }

  /// ⌘← in a real page's field moves its caret to the line's start, and no pane command runs.
  func testCmdLeftInARealPagesFieldMovesTheCaretOnly() throws {
    let rig = rig()
    try bindDefaults(rig)
    let (page, send) = realPage(rig, "<input id=f value='hello world'><script>f.focus();f.setSelectionRange(11,11)</script>")
    send(key("\u{F702}", 123, [.command, .numericPad, .function]))
    XCTAssertEqual(evaluate(page, "String(f.selectionStart)"), "0", "the caret moved")
    XCTAssertEqual(rig.commands, [])
  }

  /// ⌃Tab is Harness's tab key before a real page, even one with its own ⌃Tab handler: the next tab, and the page
  /// never sees it.
  func testCtrlTabSwitchesTabBeforeARealPageThatHandlesIt() throws {
    let rig = rig()
    try bindDefaults(rig)
    let (page, send) = realPage(rig, """
      <p>Tabs.</p><script>window.seen = ''; addEventListener('keydown', e => {
        if (e.ctrlKey && e.key === 'Tab') { e.preventDefault(); seen += 'ctrlTab ' } })</script>
      """)
    send(key("\t", 48, .control))
    XCTAssertEqual(evaluate(page, "seen"), "")
    XCTAssertEqual(rig.commands, ["swarm.next"])
  }

  /// A page-first chord acts once: a key the page takes is never Harness's too, and one it leaves Harness acts on
  /// once, when WebKit sends it again and it comes up the responder chain to Flutter's controller.
  func testAPageFirstChordActsOnceInThePageOrInHarness() throws {
    let rig = rig()
    try bindDefaults(rig, adding: ["ctrl+b": "test.chord"])
    let web = webKitPage(rig)
    let page = web.page
    func type(_ characters: String, _ code: UInt16, _ flags: NSEvent.ModifierFlags) {
      web.send(key(characters, code, flags))
    }
    for (name, characters, code, flags, command) in [
      ("⌃B", "\u{2}", UInt16(11), NSEvent.ModifierFlags.control, "test.chord"),
      ("⌘←", "\u{F702}", UInt16(123), [.command, .numericPad, .function], "pane.focus_left"),
    ] {
      page.takes = [code]
      type(characters, code, flags)
      XCTAssertEqual(rig.commands, [], "\(name) the page took")
      page.takes = []
      type(characters, code, flags)
      XCTAssertEqual(rig.commands, [command], "\(name) the page left")
      XCTAssertEqual(page.asked, [code, code], "\(name) asked the page once each time")
      rig.commands = []
      page.asked = []
    }
  }

  /// A release whose press the keymap took is the window's: the page never saw that press.
  func testAReleaseWhosePressTheKeymapTookIsTheWindows() throws {
    let rig = rig()
    press(rig, at: NSPoint(x: 600, y: 200))
    bindKeys(rig)
    XCTAssertTrue(rig.window.performKeyEquivalent(with: key("h", 4, .command)))
    let release = NSEvent.keyEvent(with: .keyUp, location: .zero, modifierFlags: .command, timestamp: 0,
      windowNumber: 0, context: nil, characters: "h", charactersIgnoringModifiers: "h", isARepeat: false, keyCode: 4)!
    rig.window.sendEvent(release)
    XCTAssertFalse(try XCTUnwrap(rig.window.keymapMenu).releasesPageKey(4), "the window let H go")
  }

  /// Edit ▸ Copy with a page holding the keys copies the page's own selection.
  func testEditCopyFromAPageCopiesThePage() {
    let rig = rig(window: KeyWindow(contentRect: NSRect(x: 0, y: 0, width: 800, height: 400), styleMask: [.titled],
      backing: .buffered, defer: false))
    press(rig, at: NSPoint(x: 600, y: 200))
    rig.window.perform(NSSelectorFromString("copyFromMenuBar:"), with: nil)
    XCTAssertEqual(rig.page.edits, ["copy"])
  }

  /// ⌘V as a person types it (the left Command key named) and as a dictation tool or clipboard manager posts it (the
  /// Command flag alone, #838), with a page holding the keys: the page pastes once, whether its own field takes the key
  /// or WebKit hands it back, and nothing reaches Flutter's input or the terminal behind it.
  func testAPostedOrTypedCmdVFromAPagePastesThePageOnce() throws {
    let rig = rig()
    try bindDefaults(rig)
    let web = webKitPage(rig)
    func cmdV(_ sides: UInt) -> NSEvent {
      NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: .init(rawValue: NSEvent.ModifierFlags.command.rawValue | sides),
        timestamp: 0, windowNumber: 0, context: nil, characters: "v", charactersIgnoringModifiers: "v",
        isARepeat: false, keyCode: 9)!
    }
    for (name, event) in [("typed", cmdV(0x8)), ("posted", cmdV(0))] {
      // As the app's key monitor hands it on: a page reads a posted key as it is.
      let seen = PostedKeys.forWindow(rig.window, event, inFlutter: rig.window.keyboardInFlutter)
      XCTAssertTrue(seen === event, "\(name): the page gets the key as it came")
      web.page.takes = [9]
      web.send(seen)
      XCTAssertEqual(web.page.asked, [9], "\(name): the page's field pasted it")
      XCTAssertEqual(web.page.edits, [], "\(name): and nobody pasted again")
      web.page.takes = []
      web.send(seen)
      XCTAssertEqual(web.page.asked, [9, 9], name)
      XCTAssertEqual(web.page.edits, ["paste"], "\(name): one the page left pastes into the page once")
      XCTAssertEqual(rig.input.got, [], "\(name): nothing reached Flutter's input")
      XCTAssertEqual(rig.commands, [], name)
      web.page.asked = []
      web.page.edits = []
    }
  }

  /// With the terminal holding the keys, a posted ⌘V is made whole for Flutter, which pastes it as a typed one.
  func testAPostedCmdVIsMadeWholeOnlyWhileFlutterHasTheKeys() {
    let rig = rig()
    let posted = NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: .command, timestamp: 0,
      windowNumber: rig.window.windowNumber, context: nil, characters: "v", charactersIgnoringModifiers: "v",
      isARepeat: false, keyCode: 9)!
    XCTAssertTrue(rig.window.keyboardInFlutter)
    XCTAssertFalse(PostedKeys.forWindow(rig.window, posted, inFlutter: rig.window.keyboardInFlutter) === posted)
    press(rig, at: NSPoint(x: 600, y: 200))
    XCTAssertFalse(rig.window.keyboardInFlutter, "a page has them")
    XCTAssertTrue(PostedKeys.forWindow(rig.window, posted, inFlutter: rig.window.keyboardInFlutter) === posted)
  }

  /// Edit ▸ Paste with a page holding the keys pastes into the page, as Edit ▸ Copy copies from it.
  func testEditPasteFromAPagePastesThePage() {
    let rig = rig(window: KeyWindow(contentRect: NSRect(x: 0, y: 0, width: 800, height: 400), styleMask: [.titled],
      backing: .buffered, defer: false))
    press(rig, at: NSPoint(x: 600, y: 200))
    rig.window.perform(NSSelectorFromString("pasteFromMenuBar:"), with: nil)
    XCTAssertEqual(rig.page.edits, ["paste"])
    XCTAssertEqual(rig.input.got, [])
  }

  /// A bound Ctrl chord is the page's first (a page's editor may use it); it acts when the page leaves it.
  func testABoundCtrlChordActsOnlyWhenThePageLeavesIt() {
    let rig = rig()
    press(rig, at: NSPoint(x: 600, y: 200))
    bindKeys(rig)
    XCTAssertEqual(rig.window.pageKeyRoute(key("\u{2}", 11, .control), ahead: true), .onward)
    XCTAssertEqual(rig.commands, [])
    XCTAssertEqual(rig.window.pageKeyRoute(key("\u{2}", 11, .control), ahead: false), .keymap)
    XCTAssertEqual(rig.commands, ["test.chord"])
  }

  /// With the keymap bound, keys nobody bound still go where they went: paste to the page, plain letters nowhere.
  func testUnboundKeysFromAPageGoWhereTheyWent() {
    let rig = rig()
    press(rig, at: NSPoint(x: 600, y: 200))
    bindKeys(rig)
    XCTAssertEqual(rig.window.pageKeyRoute(key("v", 9, .command), ahead: true), .onward)
    XCTAssertEqual(rig.window.pageKeyRoute(key("v", 9, .command), ahead: false), .page(#selector(NSText.paste(_:))))
    XCTAssertEqual(rig.window.pageKeyRoute(key("a", 0), ahead: true), .onward)
    XCTAssertEqual(rig.window.pageKeyRoute(key("a", 0), ahead: false), .drop)
    XCTAssertEqual(rig.window.pageKeyRoute(key("w", 13, .command), ahead: false), .menu)
    XCTAssertEqual(rig.commands, [])
  }

  /// With Flutter's input holding the keyboard, every key is Flutter's, as before.
  func testWithTheTerminalHoldingTheKeyboardEveryKeyIsFlutters() {
    let rig = rig()
    for event in [key("a", 0), key("\u{1b}", 53), key("v", 9, .command), key("\u{3}", 8, .control)] {
      XCTAssertEqual(rig.window.pageKeyRoute(event, ahead: false), .flutter)
    }
  }
}
