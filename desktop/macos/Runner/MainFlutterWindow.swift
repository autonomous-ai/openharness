import Cocoa
import FlutterMacOS
import WebKit

/// Channel the app menu talks to Dart over.
///
/// One-way: AppKit reports that a menu item fired, Dart decides what that
/// means. Nothing about updating lives on this side.
private let kMenuChannel = "harness/app_menu"

/// Channel Dart calls INTO this side over, to read a native image off the general pasteboard.
/// Flutter's own `Clipboard` API only ever sees `text/plain` — see `terminal_panel.dart`'s
/// `_paste()` — so a real image (a screenshot, "Copy Image" from a browser, ...) needs this native
/// round trip instead. The other direction of `harness/clipboard_image` (Dart calling Swift) rather
/// than `harness/app_menu`'s (Swift calling Dart). It also answers for the FILES a pasteboard
/// holds (`readFilePaths`), which Flutter's `Clipboard` cannot see either, and for its text (`hasText`, `readText`),
/// which Flutter's engine reads on main (`lib/clipboard/native_clipboard_messenger.dart`).
private let kClipboardImageChannel = "harness/clipboard_image"

/// Channel Dart asks for the font families installed on this Mac, for the terminal font picker
/// (`lib/terminal/installed_fonts.dart`). `NSFontManager` answers in a fraction of a second where
/// `system_profiler SPFontsDataType` takes ~10s, and it can say which families are monospaced.
private let kFontsChannel = "harness/fonts"

/// Channel Dart starts the main thread's stall line on (`MainThreadStallLog.swift`), with the app log's folder; each
/// stall then comes back on it as `stall` for the count.
private let kStallLogChannel = "harness/stall_log"

/// Channel for which page has the keyboard. AppKit tells Dart `pageKeyboard` `{x, y, width, height}` (the page's frame
/// in Flutter's view, logical points from the top left) when a press gives a page the keyboard, and only then; Dart
/// asks `focusPage` with the same keys when its focus comes back to that page's pane, and hears whether it took it; and
/// `releasePage` when its focus leaves for a pane with no text input, which gives the keys back to Flutter's view
/// (with `true`, for its ask: only if the page its last focusPage gave them to has them).
private let kPageKeyboardChannel = "harness/page_keyboard"

class MainFlutterWindow: NSWindow, InstantResizing {
  /// True only while the opening maximise runs (task #3559). AppKit's zoom
  /// animates the resize on the main thread, ~400-500 ms before the first
  /// Flutter frame; at launch the window is not on screen long enough to be
  /// worth animating. Every later zoom (the green button) keeps its animation.
  var resizesInstantly = false

  override func animationResizeTime(_ newFrame: NSRect) -> TimeInterval {
    resizesInstantly ? 0 : super.animationResizeTime(newFrame)
  }

  /// A press on a web view (a viewer, a web pane, the Browser) gives it the keyboard. AppKit leaves
  /// it with Flutter's text input, which a terminal or box holds, and every letter typed on the page
  /// went there instead (#6414). A press anywhere else is Flutter's; a click into a terminal or box
  /// takes the keyboard back through Flutter's own show.
  override func sendEvent(_ event: NSEvent) {
    // A sequence's next stroke, a plain letter too, comes here and not to performKeyEquivalent. A release whose
    // press the keymap took is not the page's either.
    if event.type == .keyDown, pageKeyRoute(event, ahead: true) == .keymap { return }
    if event.type == .keyUp, Self.pageHolds(firstResponder),
       keymapMenu?.releasesPageKey(event.keyCode) == true {
      return
    }
    if Self.isPress(event.type), let webView = Self.webView(at: event.locationInWindow, in: contentView) {
      // A press on a page, the one that has the keys too: a release for an earlier ask is not this page's.
      askedPage = nil
      if !Self.holds(webView, firstResponder) { give(webView, pressed: true) }
    }
    super.sendEvent(event)
  }

  /// Before the page and the menu bar (Hide ⌘H, Minimize ⌘M): a chord the person bound runs its command. Then,
  /// with a page holding the keys, the app menu's own items (Quit, Hide Others), which a page that swallows its keys
  /// would take; every other key the page sees first.
  override func performKeyEquivalent(with event: NSEvent) -> Bool {
    switch pageKeyRoute(event, ahead: true) {
    case .keymap: return true
    case .onward: if menuBar()?.items.first?.submenu?.performKeyEquivalent(with: event) == true { return true }
    default: break
    }
    return super.performKeyEquivalent(with: event)
  }

  /// The menu bar. Once Dart sends the keymap it is the one that keeps it and runs its commands.
  var menuBar: () -> NSMenu? = { NSApp.mainMenu }
  var keymapMenu: HarnessKeymapMenu? { menuBar() as? HarnessKeymapMenu }

  /// Where a key goes while a page has the keyboard: asked [ahead] of the page, and again if the page leaves it.
  func pageKeyRoute(_ event: NSEvent, ahead: Bool) -> PageKeyRoute {
    guard let page = HarnessKeymapMenu.page(holding: firstResponder) else { return .flutter }
    if keymapMenu?.takesPageKey(event, page: page, ahead: ahead) == true { return .keymap }
    return ahead ? .onward : PageKeyRoute.left(event)
  }

  /// The page Dart's last focusPage gave the keyboard to, for a release of that ask. Weak: a closed page goes.
  private weak var askedPage: WKWebView?

  /// The page a press or Dart's focusPage is giving the keyboard to, only while that move runs.
  private var pageGrant: WKWebView?

  /// Whether that move is a press's: only a press is told to Dart. focusPage's grant is answered by its reply; told
  /// as well, Dart took it for a press and put the frame back on a page its focus had left while it asked (a held pane
  /// key's next move), and the releasePage it sent for that move gave the keys to Flutter's view: letters to nobody.
  private var grantIsPress = false

  /// Flutter's own classes: its view, which the engine hands the keyboard to at its text input's clearClient and
  /// hide, and that text input, an NSTextView, which takes it at show.
  var flutterBundle = Bundle(for: FlutterViewController.self)

  func isFlutters(_ object: AnyObject) -> Bool { Bundle(for: type(of: object)) == flutterBundle }

  /// Tells Dart which page took the keyboard, so it focuses that page's pane.
  var pageKeyboardReporter: (([String: Double]) -> Void)?

  @discardableResult
  private func give(_ webView: WKWebView, pressed: Bool) -> Bool {
    pageGrant = webView
    grantIsPress = pressed
    defer {
      pageGrant = nil
      grantIsPress = false
    }
    return makeFirstResponder(webView)
  }

  /// Only Harness gives a page the keyboard. WebKit asks for it whenever a page's own script focuses (focus(),
  /// autofocus, a page loaded), and the letters meant for a terminal went to the page. Flutter's engine takes it
  /// back to its view whenever Dart lets its text input go, which a press on the page itself makes Dart do; the
  /// page keeps it then. Flutter's text input takes it back at show: a click into a terminal or box.
  override func makeFirstResponder(_ responder: NSResponder?) -> Bool {
    let holder = HarnessKeymapMenu.page(holding: firstResponder)
    if let page = HarnessKeymapMenu.page(holding: responder) {
      // Inside the page that has the keyboard already, WebKit moves it as it likes.
      guard page === pageGrant || page === holder else { return false }
      guard super.makeFirstResponder(responder) else { return false }
      if page !== holder {
        leftPage(holder)
        if grantIsPress, let frame = pageFrame(page) {
          pageKeyboardReporter?(["x": frame.minX, "y": frame.minY, "width": frame.width, "height": frame.height])
        }
      }
      return true
    }
    if holder != nil, let responder, isFlutters(responder),
       !(responder is NSTextView) {
      return false
    }
    guard super.makeFirstResponder(responder) else { return false }
    leftPage(holder)
    return true
  }

  /// The keys left [holder]: a sequence begun there ends, as Flutter's keymap ends one when its focus moves, and
  /// the keys it holds are forgotten. Else a lone stroke back on the page finished it, and a release that went
  /// elsewhere left the page's own next one eaten.
  private func leftPage(_ holder: WKWebView?) {
    if holder != nil { keymapMenu?.suspendPageKeys() }
  }

  override func resignKey() {
    super.resignKey()
    keymapMenu?.suspendPageKeys()
  }

  /// Dart's focusPage: its focus came back to a page's pane (a menu or a dialog closed), so that page takes the
  /// keyboard again. [rect] names the page as pageKeyboard does. The page must be the one a press at its centre
  /// would reach: one in another tab is hidden, one under a zoomed pane or another page is covered.
  func focusPage(_ rect: NSRect) -> Bool {
    // A refused ask asks for no page: its release frees none.
    askedPage = nil
    guard let content = contentView else { return false }
    let centre = NSPoint(x: rect.midX, y: rect.midY)
    // Of the pages at the centre, the one whose frame is nearest the rectangle Dart sent.
    let named = Self.pages(in: content).compactMap { page -> (page: WKWebView, distance: CGFloat)? in
      guard !page.isHiddenOrHasHiddenAncestor, let frame = pageFrame(page), frame.contains(centre) else { return nil }
      return (page, abs(frame.minX - rect.minX) + abs(frame.minY - rect.minY)
        + abs(frame.width - rect.width) + abs(frame.height - rect.height))
    }.min { $0.distance < $1.distance }?.page
    let local = NSPoint(x: centre.x, y: content.isFlipped ? centre.y : content.bounds.height - centre.y)
    guard let page = named, Self.webView(at: content.convert(local, to: nil), in: content) === page else { return false }
    guard Self.holds(page, firstResponder) || give(page, pressed: false) else { return false }
    askedPage = page
    return true
  }

  /// Dart's releasePage: its focus left the page's pane for one with no text input (a Finder tile, a menu of
  /// buttons, the pane closed, another tab), where no show takes the keys back, so they go to Flutter's view as
  /// the engine itself puts them. Past the window's own rule, which keeps a page's keys from Flutter's view.
  /// [asked]: Dart's focus left a page whose ask was in flight, so only the page focusPage last gave the keys to
  /// lets go, wherever a re-lay moved it since; another that has them since (a press) keeps them. Calls are handled
  /// in the order Dart sends them, so a later ask for another page comes after this release.
  @discardableResult
  func releasePage(asked: Bool = false) -> Bool {
    guard let holder = HarnessKeymapMenu.page(holding: firstResponder) else { return false }
    if asked, holder !== askedPage { return false }
    guard let view = flutterView(), super.makeFirstResponder(view) else { return false }
    leftPage(holder)
    return true
  }

  /// Flutter's view: the first of Flutter's own views, nearest the window's content, that takes the keys and is no
  /// text input or page. The wrapper the engine lays around it takes none.
  private func flutterView() -> NSView? {
    var level = contentView.map { [$0] } ?? []
    while !level.isEmpty {
      if let view = level.first(where: {
        isFlutters($0) && $0.acceptsFirstResponder && !($0 is NSTextView || $0 is WKWebView)
      }) {
        return view
      }
      level = level.flatMap { $0 is WKWebView ? [] : $0.subviews }
    }
    return nil
  }

  /// focusPage's argument: `{x, y, width, height}` in logical points, the size not empty.
  static func pageRect(_ arguments: Any?) -> NSRect? {
    guard let map = arguments as? [String: Any] else { return nil }
    let values = ["x", "y", "width", "height"].compactMap { (map[$0] as? NSNumber)?.doubleValue }
    guard values.count == 4, values.allSatisfy(\.isFinite), values[2] > 0, values[3] > 0 else { return nil }
    return NSRect(x: values[0], y: values[1], width: values[2], height: values[3])
  }

  /// Every web view laid in [view], pages not looked into.
  private static func pages(in view: NSView) -> [WKWebView] {
    view.subviews.flatMap { sub -> [WKWebView] in
      if let page = sub as? WKWebView { return [page] }
      return pages(in: sub)
    }
  }

  /// [page]'s frame in Flutter's view, in its logical points from the top left, as Dart lays its panes.
  func pageFrame(_ page: WKWebView) -> NSRect? {
    guard let content = contentView else { return nil }
    var frame = content.convert(page.bounds, from: page)
    if !content.isFlipped { frame.origin.y = content.bounds.height - frame.maxY }
    return frame
  }

  static func isPress(_ type: NSEvent.EventType) -> Bool {
    switch type {
    case .leftMouseDown, .rightMouseDown, .otherMouseDown: return true
    default: return false
    }
  }

  /// The web view under [point] (window coordinates), if the press lands on one.
  ///
  /// Asks each view laid in the window, top first. desktop_drop lays a bare view over the whole of
  /// Flutter's for drags, and every press hit-tests to it; it is passed over. Flutter's own view
  /// answers with the web view, or with itself where Flutter draws over the page (a menu, a dialog).
  static func webView(at point: NSPoint, in content: NSView?) -> WKWebView? {
    guard let content else { return nil }
    let local = content.convert(point, from: nil)
    for laid in content.subviews.reversed() {
      guard let hit = laid.hitTest(local) else { continue }
      if hit === laid && laid.subviews.isEmpty { continue }
      var view: NSView? = hit
      while let current = view {
        if let webView = current as? WKWebView { return webView }
        view = current.superview
      }
      return nil
    }
    return nil
  }

  /// Whether [responder] is [webView] or inside it: the keyboard is the page's already.
  static func holds(_ webView: WKWebView, _ responder: NSResponder?) -> Bool {
    guard let view = responder as? NSView else { return false }
    return view === webView || view.isDescendant(of: webView)
  }

  /// Whether [responder] is a web view or inside one: a page has the keyboard.
  static func pageHolds(_ responder: NSResponder?) -> Bool {
    HarnessKeymapMenu.page(holding: responder) != nil
  }

  private var swarmTitlebar: SwarmTitlebar?
  private var menuChannel: FlutterMethodChannel?
  private var clipboardImageChannel: FlutterMethodChannel?
  private var fontsChannel: FlutterMethodChannel?
  private var stallLogChannel: FlutterMethodChannel?
  private var pageKeyboardChannel: FlutterMethodChannel?
  private var notifications: HarnessNotifications?
  private var postedKeys: Any?

  override func awakeFromNib() {
    // Before the engine exists, so a move never interrupts the first-run setup.
    MoveToApplications.offerIfNeeded()
    // Before the engine exists: its first frame already draws from the
    // back-buffer cache the first one patches (flutter/flutter#185394), and
    // text was seen garbled from the first frames, which the second one mends.
    SurfaceCacheGuard.install()
    FrameGuard.install()
    let flutterViewController = HarnessFlutterViewController()
    let windowFrame = self.frame
    self.contentViewController = flutterViewController
    self.setFrame(windowFrame, display: true)

    RegisterGeneratedPlugins(registry: flutterViewController)
    AppDelegate.installCommunityLinks(messenger: flutterViewController.engine.binaryMessenger)
    HarnessDeviceApp.install(messenger: flutterViewController.engine.binaryMessenger)
    MoveToApplications.installChannel(messenger: flutterViewController.engine.binaryMessenger)
    SessionLock.install(messenger: flutterViewController.engine.binaryMessenger)

    menuChannel = FlutterMethodChannel(
      name: kMenuChannel,
      binaryMessenger: flutterViewController.engine.binaryMessenger
    )
    swarmTitlebar = SwarmTitlebar(window: self, messenger: flutterViewController.engine.binaryMessenger)
    installClipboardImageChannel(messenger: flutterViewController.engine.binaryMessenger)
    installFontsChannel(messenger: flutterViewController.engine.binaryMessenger)
    installStallLogChannel(messenger: flutterViewController.engine.binaryMessenger)
    installPageKeyboardChannel(messenger: flutterViewController.engine.binaryMessenger)
    notifications = HarnessNotifications(messenger: flutterViewController.engine.binaryMessenger)

    // Flutter's own theme does not reach AppKit — every native surface (the
    // menu bar, the window's title bar and its traffic lights, any AppKit
    // sheet) follows `NSApp.appearance`, not
    // `MaterialApp.theme`. Dark until Dart's first palette arrives (the saved
    // one, sent before the first frame); `SwarmTabStrip.updatePalette` then
    // follows the palette's own brightness rather than the Mac's setting.
    NSApp.appearance = NSAppearance(named: .darkAqua)

    installAppMenuItems()
    installViewMenuItems()
    installHelpMenuItems()
    takeOverAboutItem()
    takeOverEditItem("copy:", with: #selector(copyFromMenuBar(_:)))
    takeOverEditItem("paste:", with: #selector(pasteFromMenuBar(_:)))
    HarnessAppMenu.arrange()
    if postedKeys == nil {
      postedKeys = PostedKeys.watch(self) { [weak self] in self?.keyboardInFlutter == true }
    }

    super.awakeFromNib()
  }

  /// About Tim opens Tim's own About box (#5595), drawn in Flutter as on
  /// Windows and Linux, in place of AppKit's stock panel.
  ///
  /// The item is retargeted rather than replaced, so it keeps its place, its
  /// title and its localisation from the nib.
  private func takeOverAboutItem() {
    guard let appMenu = NSApp.mainMenu?.item(at: 0)?.submenu else { return }
    // Matched by selector NAME rather than `#selector(...)`. AppKit declares
    // several `orderFrontStandardAboutPanel` overloads, so the literal form is
    // ambiguous enough that the compiler offers a fix-it for a DIFFERENT method
    // — and a mismatch here fails silently: the guard falls through, the item
    // keeps its stock action, and About Tim quietly opens AppKit's stock panel
    // in place of Tim's box.
    guard let about = appMenu.items.first(where: {
      $0.action.map(NSStringFromSelector) == "orderFrontStandardAboutPanel:"
    }) else { return }
    about.target = self
    about.action = #selector(showAbout(_:))
  }

  @objc private func showAbout(_ sender: Any?) {
    menuChannel?.invokeMethod("showAbout", arguments: nil)
  }

  /// Edit ▸ Copy asks Dart first (#6035). AppKit sends copy: to the first
  /// responder, which over a terminal pane is Flutter's text input view: it
  /// holds none of the pane's text, so the item was dimmed. Dart copies a
  /// focused pane's selection as its other ways to copy do and answers true;
  /// anywhere else, or with another window in front, copy: is passed on as
  /// AppKit's menu sends it ([MenuBarEdit]), a text field's own.
  ///
  /// Retargeted rather than replaced, as About is, so it keeps its place,
  /// title and localisation from the nib. It still has no key equivalent:
  /// ⌘C stays Flutter's.
  private func takeOverEditItem(_ original: String, with action: Selector) {
    for menu in NSApp.mainMenu?.items ?? [] {
      guard let item = menu.submenu?.items.first(where: {
        $0.action.map(NSStringFromSelector) == original
      }) else { continue }
      item.target = self
      item.action = action
      return
    }
  }

  @objc private func copyFromMenuBar(_ sender: Any?) {
    // A page or a native field with the keyboard copies its own selection, not the terminal's that keeps Flutter's
    // focus.
    guard let channel = editChannel else {
      MenuBarEdit.send(to: isKeyWindow ? firstResponder : nil, from: sender)
      return
    }
    channel.invokeMethod("copy", arguments: nil) { answer in
      if (answer as? Bool) != true {
        MenuBarEdit.send(from: sender)
      }
    }
  }

  /// Flutter's input view is an NSTextView. Its paste: reads the clipboard
  /// on main, bypassing the pane and the Flutter field's clipboard reader.
  @objc private func pasteFromMenuBar(_ sender: Any?) {
    guard let channel = editChannel else {
      MenuBarEdit.send(to: isKeyWindow ? firstResponder : nil, from: sender, action: "paste:")
      return
    }
    channel.invokeMethod("paste", arguments: nil)
  }

  /// Dart's, for an Edit item: only in the front window with the keyboard in Flutter.
  private var editChannel: FlutterMethodChannel? {
    isKeyWindow && keyboardInFlutter ? menuChannel : nil
  }

  /// Whether what has the keyboard is Flutter's (its view or its text input), not a web page or a native field.
  var keyboardInFlutter: Bool {
    guard let responder = firstResponder, !Self.pageHolds(responder) else { return false }
    return isFlutters(responder)
  }

  /// Puts Check for Updates… in the application menu; [HarnessAppMenu.arrange]
  /// gives it its place. Keyboard Shortcuts… lives in Help.
  ///
  /// Added here rather than in MainMenu.xib so the whole menu bar keeps coming
  /// from the nib — declaring it in Dart with PlatformMenuBar would replace the
  /// bar wholesale, taking Edit and Window with it, and with them the standard
  /// Cut/Copy/Paste shortcuts a terminal window needs.
  private func installAppMenuItems() {
    guard let appMenu = NSApp.mainMenu?.item(at: 0)?.submenu else { return }
    // awakeFromNib can run more than once if the nib is reloaded; a second
    // pass must not stack duplicate rows onto the menu.
    guard appMenu.indexOfItem(withTag: updateMenuItemTag) == -1 else { return }
    appMenu.insertItem(
      menuItem(
        title: "Check for Updates…",
        action: #selector(checkForUpdates(_:)),
        symbol: "arrow.triangle.2.circlepath",
        tag: updateMenuItemTag
      ),
      at: insertionIndex(in: appMenu)
    )
  }

  /// Help: learning Harness first — the Welcome Tour (the first-run slides,
  /// again), Quick Start, Keyboard Practice, and the shortcut sheet — then
  /// the two things support asks for.
  ///
  /// Keyboard Shortcuts… ⌘/ sits where people look for it in every Mac app,
  /// and AppKit prints ⌘/ beside it, which is how people learn the chord.
  /// Export Logs… is the bug-report zip, from a menu every build has (Settings
  /// ▸ Debug carries the same action but is hidden in a shipped app, and the
  /// person whose dial got stuck is running a shipped app).
  private func installHelpMenuItems() {
    guard let helpMenu = NSApp.mainMenu?.item(withTitle: "Help")?.submenu else { return }
    guard helpMenu.indexOfItem(withTag: exportLogsMenuItemTag) == -1 else { return }
    let items: [NSMenuItem] = [
      menuItem(title: "Welcome Tour", action: #selector(welcomeTour(_:)), symbol: "sparkles", tag: welcomeTourMenuItemTag),
      menuItem(title: "Quick Start", action: #selector(quickStart(_:)), symbol: "terminal", tag: 7310),
      menuItem(title: "Keyboard Practice", action: #selector(keyboardPractice(_:)), symbol: "keyboard", tag: 7311),
      menuItem(
        title: "Keyboard Shortcuts…",
        action: #selector(showShortcuts(_:)),
        symbol: "command",
        tag: shortcutsMenuItemTag,
        keyEquivalent: "/"
      ),
      NSMenuItem.separator(),
      menuItem(title: "Export Logs…", action: #selector(exportLogs(_:)), symbol: "doc.zipper", tag: exportLogsMenuItemTag),
      NSMenuItem.separator(),
    ]
    for (index, item) in items.enumerated() { helpMenu.insertItem(item, at: index) }
  }

  /// The Safari/Chrome/Terminal.app "Font" convention, in the SAME menu and the SAME order those
  /// apps use it in — this is deliberately a NATIVE menu, not a row in Dart's own ⌘/ sheet: AppKit
  /// already owns "View" in the menu bar, already prints the key equivalent beside each item, and
  /// a native key equivalent is handled by the responder chain before Flutter's own keyboard
  /// handling ever sees the event — a Dart-side `CallbackShortcuts` binding on the same chord would
  /// never fire once this exists, so there is exactly one implementation, not two.
  private func installViewMenuItems() {
    guard let viewMenu = NSApp.mainMenu?.item(withTitle: "View")?.submenu else { return }
    guard viewMenu.indexOfItem(withTag: layoutMenuItemTag) == -1 else { return }

    // Terminal.app's own View menu keeps its font-size trio well above Enter Full Screen, in its
    // own bracketed section. The nib's "Enter Full Screen" must stay LAST — appending after it
    // (the previous approach) put this section in the wrong place relative to that convention, so
    // this inserts before it instead. Matched by ACTION alone (not `indexOfItem(withTarget:
    // andAction:)`, which requires an EXACT target match — the nib wires this to Interface
    // Builder's First Responder placeholder, which does not reliably read back as a literal `nil`
    // target here) — same reason insertionIndex(in:) below matches by action too: a first-responder
    // action survives menu-bar localization, a hardcoded index does not.
    //
    // No leading separator is added here: AppKit's own automatic window-tabbing injection
    // ("Show Tab Bar"/"Show All Tabs", enabled by default and not opted out of anywhere in this
    // project) always leaves its own separator directly above "Enter Full Screen" — but it runs on
    // its own schedule, at some point AFTER this method (observed empirically: a second, adjacent
    // separator added here shows up doubled, because this method's own insertion point is computed
    // before that injection happens). Matching Terminal.app's spacing this way, by omission, is more
    // reliable than trying to race or detect AppKit's exact timing.
    let fullScreenIndex = viewMenu.items.firstIndex {
      $0.action == #selector(NSWindow.toggleFullScreen(_:))
    }
    var at = fullScreenIndex ?? viewMenu.numberOfItems

    // The grid's shape, and the only way to it with a mouse. It was reachable
    // by ⌘L alone at first, which is the same mistake the shortcut sheet's own
    // comment describes above: a command nobody can see is a command nobody
    // uses — and worse here, the native terminal holds the keyboard, so the
    // Dart-side binding does not even fire while a pane has focus. As a native
    // key equivalent it is handled by the responder chain first, so it works
    // wherever the focus happens to be.
    //
    // Cmd-Shift-L matches the workspace keymap.
    viewMenu.insertItem(
      menuItem(
        title: "Layout…",
        action: #selector(showLayout(_:)),
        symbol: "square.grid.2x2",
        tag: layoutMenuItemTag,
        keyEquivalent: "l"
      ),
      at: at
    )
    at += 1
    viewMenu.insertItem(NSMenuItem.separator(), at: at)
    at += 1
    viewMenu.insertItem(
      menuItem(
        title: "Default Font Size",
        action: #selector(resetTerminalFontSize(_:)),
        symbol: "textformat.size",
        tag: resetFontMenuItemTag,
        keyEquivalent: "0"
      ),
      at: at
    )
    at += 1
    viewMenu.insertItem(
      menuItem(
        title: "Bigger",
        action: #selector(increaseTerminalFontSize(_:)),
        symbol: "character",
        tag: biggerFontMenuItemTag,
        // "+" (not "=") is the literal string AppKit's own zoom-style menus use — it renders as ⌘+
        // and, since the default keyEquivalentModifierMask has no .shift in it, still fires on the
        // plain, easy-to-reach ⌘= keypress, matching Safari/Chrome/Terminal.app exactly.
        keyEquivalent: "+"
      ),
      at: at
    )
    at += 1
    viewMenu.insertItem(
      menuItem(
        title: "Smaller",
        action: #selector(decreaseTerminalFontSize(_:)),
        symbol: "character",
        tag: smallerFontMenuItemTag,
        keyEquivalent: "-"
      ),
      at: at
    )
    at += 1
    viewMenu.insertItem(NSMenuItem.separator(), at: at)
  }

  private func menuItem(
    title: String,
    action: Selector,
    symbol: String,
    tag: Int,
    keyEquivalent: String = ""
  ) -> NSMenuItem {
    let item = NSMenuItem(
      title: title,
      action: action,
      keyEquivalent: keyEquivalent
    )
    item.target = self
    item.tag = tag
    if tag == layoutMenuItemTag { item.keyEquivalentModifierMask = [.command, .shift] }
    let keymapActions = [shortcutsMenuItemTag: "showShortcuts", layoutMenuItemTag: "layout",
      7310: "quickStart", 7311: "keyboardPractice"]
    if let command = keymapActions[tag] {
      item.identifier = NSUserInterfaceItemIdentifier(HarnessKeymapMenu.actionPrefix + command)
    }
    // Every other row in this menu carries a glyph, so one without reads as
    // unfinished — the gutter stays but nothing sits in it.
    item.image = HarnessControlSymbols.image(symbol, description: title)
    return item
  }

  /// Just below Show All.
  ///
  /// Located by ACTION, not by title: the titles in this menu are localised by
  /// AppKit, so "Show All" only matches while the user runs an English system.
  private func insertionIndex(in appMenu: NSMenu) -> Int {
    let showAll = appMenu.indexOfItem(
      withTarget: nil,
      andAction: #selector(NSApplication.unhideAllApplications(_:))
    )
    if showAll >= 0 { return showAll + 1 }
    let byTitle = appMenu.indexOfItem(withTitle: "Show All")
    if byTitle >= 0 { return byTitle + 1 }
    // Nothing recognisable to anchor to — sit above Quit rather than vanish.
    return max(appMenu.numberOfItems - 1, 0)
  }

  private var updateMenuItemTag: Int { 7301 }
  private var shortcutsMenuItemTag: Int { 7303 }
  private var resetFontMenuItemTag: Int { 7304 }
  private var biggerFontMenuItemTag: Int { 7305 }
  private var smallerFontMenuItemTag: Int { 7306 }
  private var layoutMenuItemTag: Int { 7307 }
  private var exportLogsMenuItemTag: Int { 7308 }
  private var welcomeTourMenuItemTag: Int { 7309 }

  @objc private func checkForUpdates(_ sender: Any?) {
    menuChannel?.invokeMethod("checkForUpdates", arguments: nil)
  }

  @objc private func exportLogs(_ sender: Any?) {
    menuChannel?.invokeMethod("exportLogs", arguments: nil)
  }

  @objc private func showLayout(_ sender: Any?) {
    menuChannel?.invokeMethod("showLayout", arguments: nil)
  }

  @objc private func showShortcuts(_ sender: Any?) {
    menuChannel?.invokeMethod("showShortcuts", arguments: nil)
  }

  @objc private func welcomeTour(_ sender: Any?) {
    menuChannel?.invokeMethod("welcomeTour", arguments: nil)
  }

  @objc private func quickStart(_ sender: Any?) {
    swarmTitlebar?.startQuickStart()
  }

  @objc private func keyboardPractice(_ sender: Any?) {
    menuChannel?.invokeMethod("keyboardPractice", arguments: nil)
  }

  @objc private func increaseTerminalFontSize(_ sender: Any?) {
    menuChannel?.invokeMethod("increaseTerminalFontSize", arguments: nil)
  }

  @objc private func decreaseTerminalFontSize(_ sender: Any?) {
    menuChannel?.invokeMethod("decreaseTerminalFontSize", arguments: nil)
  }

  @objc private func resetTerminalFontSize(_ sender: Any?) {
    menuChannel?.invokeMethod("resetTerminalFontSize", arguments: nil)
  }

  private func installFontsChannel(messenger: FlutterBinaryMessenger) {
    let channel = FlutterMethodChannel(name: kFontsChannel, binaryMessenger: messenger)
    channel.setMethodCallHandler { call, result in
      guard call.method == "listFonts" else {
        result(FlutterMethodNotImplemented)
        return
      }
      DispatchQueue.global(qos: .userInitiated).async {
        let fonts = MainFlutterWindow.installedFontFamilies()
        DispatchQueue.main.async { result(fonts) }
      }
    }
    fontsChannel = channel
  }

  private func installStallLogChannel(messenger: FlutterBinaryMessenger) {
    let channel = FlutterMethodChannel(name: kStallLogChannel, binaryMessenger: messenger)
    channel.setMethodCallHandler { [weak self] call, result in
      guard call.method == "start" else {
        result(FlutterMethodNotImplemented)
        return
      }
      guard let directory = call.arguments as? String, directory.hasPrefix("/") else {
        result(FlutterError(code: "INVALID_ARGUMENT", message: "expected the log folder's path", details: nil))
        return
      }
      // On main, once each stall ends; with no handler on the Dart side it is dropped unanswered.
      MainThreadStallLog.start(directory: directory) { [weak self] ms, place in
        let visible = self.map { $0.occlusionState.contains(.visible) && !$0.isMiniaturized } ?? false
        channel.invokeMethod("stall", arguments: ["ms": ms, "place": place, "visible": visible])
      }
      result(nil)
    }
    stallLogChannel = channel
  }

  private func installPageKeyboardChannel(messenger: FlutterBinaryMessenger) {
    let channel = FlutterMethodChannel(name: kPageKeyboardChannel, binaryMessenger: messenger)
    channel.setMethodCallHandler { [weak self] call, result in
      switch call.method {
      case "focusPage":
        guard let rect = MainFlutterWindow.pageRect(call.arguments) else {
          result(FlutterError(code: "INVALID_ARGUMENT", message: "expected {x, y, width, height}", details: nil))
          return
        }
        result(self?.focusPage(rect) ?? false)
      case "releasePage":
        guard call.arguments == nil || call.arguments is Bool else {
          result(FlutterError(code: "INVALID_ARGUMENT", message: "expected true or none", details: nil))
          return
        }
        result(self?.releasePage(asked: call.arguments as? Bool == true) ?? false)
      default:
        result(FlutterMethodNotImplemented)
      }
    }
    pageKeyboardReporter = { channel.invokeMethod("pageKeyboard", arguments: $0) }
    pageKeyboardChannel = channel
  }

  /// Every installed family as `{family, mono}`, hidden system families (a leading `.`) left out.
  ///
  /// CoreText, not `NSFontManager`: this runs off the main thread so a large font catalog never
  /// stalls the window, and AppKit's font manager is not documented safe there; CoreText is.
  private static func installedFontFamilies() -> [[String: Any]] {
    guard let names = CTFontManagerCopyAvailableFontFamilyNames() as? [String] else { return [] }
    var fonts: [[String: Any]] = []
    for family in names where !family.hasPrefix(".") {
      let descriptor = CTFontDescriptorCreateWithAttributes(
        [kCTFontFamilyNameAttribute: family] as CFDictionary)
      let font = CTFontCreateWithFontDescriptor(descriptor, 12, nil)
      fonts.append(["family": family, "mono": isMonospaced(font)])
    }
    return fonts
  }

  /// The font's own monospace trait, OR equal advances for `i`, `W` and `m` — some monospaced
  /// families (Nerd Fonts among them) do not set the trait. A symbol font (Wingdings and the like)
  /// is never monospaced here, whatever its advances: its letters are pictures.
  private static func isMonospaced(_ font: CTFont) -> Bool {
    let traits = CTFontGetSymbolicTraits(font)
    let fontClass = CTFontStylisticClass(
      rawValue: traits.rawValue & CTFontSymbolicTraits.traitClassMask.rawValue)
    if fontClass == .classSymbolic { return false }
    if traits.contains(.traitMonoSpace) { return true }
    var characters = Array("iWm".utf16)
    var glyphs = [CGGlyph](repeating: 0, count: characters.count)
    guard CTFontGetGlyphsForCharacters(font, &characters, &glyphs, characters.count),
      !glyphs.contains(0)
    else { return false }
    var advances = [CGSize](repeating: .zero, count: glyphs.count)
    CTFontGetAdvancesForGlyphs(font, .horizontal, glyphs, &advances, glyphs.count)
    guard let first = advances.first?.width, first > 0 else { return false }
    return advances.allSatisfy { abs($0.width - first) < 0.01 }
  }

  private func installClipboardImageChannel(messenger: FlutterBinaryMessenger) {
    let channel = FlutterMethodChannel(name: kClipboardImageChannel, binaryMessenger: messenger)
    channel.setMethodCallHandler { call, result in
      switch call.method {
      case "readImagePng":
        ClipboardPicture.read(.general, includeText: call.arguments as? Bool == true) { answer in
          switch answer {
          case .text(let text): result(text)
          case .png(let bytes): result(FlutterStandardTypedData(bytes: bytes))
          case .empty: result(nil)
          case .timedOut: result(FlutterError(code: "CLIPBOARD_TIMED_OUT", message: nil, details: nil))
          case .failed: result(FlutterError(code: "CLIPBOARD_READ_FAILED", message: nil, details: nil))
          }
        }
      case "writeImagePng":
        guard let bytes = (call.arguments as? FlutterStandardTypedData)?.data else {
          result(FlutterError(code: "INVALID_ARGUMENT", message: "expected PNG bytes", details: nil))
          return
        }
        result(MainFlutterWindow.writeClipboardImagePng(bytes))
      case "hasText":
        result(ClipboardReader.hasText(.general))
      case "readText":
        ClipboardReader.read(.general, body: ClipboardReader.text) {
          result(MainFlutterWindow.clipboardAnswer($0))
        }
      case "readFilePaths":
        // Beside the files Finder also leaves each file's NAME as text and its ICON as an image, so a caller that
        // wants the files has to ask for them first: the text and the picture are not what was copied.
        ClipboardReader.read(.general, body: ClipboardReader.filePaths) {
          result(MainFlutterWindow.clipboardAnswer($0))
        }
      default:
        result(FlutterMethodNotImplemented)
      }
    }
    clipboardImageChannel = channel
  }

  /// Writes PNG bytes onto the general pasteboard, replacing whatever was there — the LOCAL half
  /// of native image drag-drop (`_dropImage` in pane_grid.dart): when the pane's machine is this
  /// same computer, the app puts the dropped image on ITS OWN clipboard directly instead of
  /// sending it over the terminal wire, then forwards a Ctrl+V so the engine reads it exactly as
  /// it already does for an ordinary local clipboard paste.
  private static func writeClipboardImagePng(_ data: Data) -> Bool {
    let pasteboard = NSPasteboard.general
    pasteboard.clearContents()
    return pasteboard.setData(data, forType: .png)
  }

  /// A clipboard read as the channel answers it. The code is `NativeClipboard.timedOut` in Dart.
  private static func clipboardAnswer<Value>(_ answer: ClipboardReader.Answer<Value>) -> Any? {
    switch answer {
    case .value(let value):
      return value
    case .timedOut:
      return FlutterError(
        code: "CLIPBOARD_TIMED_OUT", message: "the clipboard's owner did not answer in time", details: nil)
    }
  }
}

/// Where a key goes while a page holds the keyboard.
enum PageKeyRoute: Equatable {
  /// To Flutter, as every key goes while Flutter's own input has the keyboard.
  case flutter
  /// Taken by the person's keymap: its command ran, or it was a sequence's stroke.
  case keymap
  /// On to the page, which sees it before anything else does.
  case onward
  /// To the page, as the Edit menu's item would send it; those items have no key of their own.
  case page(Selector)
  /// To the menu bar: its items (Undo, Full Screen, Emoji) act on the page or the window.
  case menu
  /// Nowhere: Flutter would hand it to the terminal or box that still has its focus (#6414).
  case drop

  private static let editKeys: [String: Selector] = [
    "c": #selector(NSText.copy(_:)), "x": #selector(NSText.cut(_:)),
    "v": #selector(NSText.paste(_:)), "a": #selector(NSText.selectAll(_:)),
  ]

  /// A key the page left and the keymap did not take. None goes to Flutter: Flutter would type it into the
  /// terminal.
  static func left(_ event: NSEvent) -> PageKeyRoute {
    let mods = event.modifierFlags.intersection(.deviceIndependentFlagsMask).subtracting(.capsLock)
    guard mods.contains(.command) else { return .drop }
    // The letter the layout gives with Cmd, as the menu reads it: "v" on a Russian layout too.
    let key = event.characters(byApplyingModifiers: .command)?.lowercased() ?? ""
    if mods == .command, let edit = editKeys[key] { return .page(edit) }
    return .menu
  }
}

/// Keys a page leaves unhandled reach here: up the responder chain, and as key equivalents
/// through Flutter's text input, which stays in the window (#6414).
final class HarnessFlutterViewController: FlutterViewController {
  override func keyDown(with event: NSEvent) {
    guard let window = view.window as? MainFlutterWindow else { return super.keyDown(with: event) }
    switch window.pageKeyRoute(event, ahead: false) {
    case .flutter:
      super.keyDown(with: event)
    case .page(let action):
      // To the page that holds this window's keys, whichever window is in front.
      _ = window.firstResponder?.tryToPerform(action, with: self)
    case .menu:
      _ = window.menuBar()?.performKeyEquivalent(with: event)
    case .keymap, .onward, .drop:
      break
    }
  }
}

/// The app menu, named Tim, in the order people act on it: what they came to do
/// first, then keeping it current, and About — which holds nothing to act on —
/// last of those; then the system's own rows.
///
/// ```
/// Add Phone…
/// Appearance…
/// Settings…            ⌘,
/// ──────────
/// Check for Updates…
/// About Tim
/// ──────────
/// Services ›
/// ──────────
/// Hide Tim             ⌘H
/// Hide Others         ⌥⌘H
/// Show All
/// ──────────
/// Quit Tim             ⌘Q
/// ```
///
/// Two places add to this menu — this window (Check for Updates) and the title
/// bar (Settings, Appearance, Add Phone) — in an order AppKit decides, so each
/// calls this once it is done, and it rebuilds the whole menu from what is
/// there. Rows are found by what they do, not where they are; anything it does
/// not know keeps a place above Quit.
enum HarnessAppMenu {
  static func arrange() {
    guard let menu = NSApp.mainMenu?.item(at: 0)?.submenu else { return }
    var rows = menu.items.filter { !$0.isSeparatorItem }
    func take(_ matches: (NSMenuItem) -> Bool) -> NSMenuItem? {
      guard let index = rows.firstIndex(where: matches) else { return nil }
      return rows.remove(at: index)
    }
    func named(_ action: String) -> (NSMenuItem) -> Bool {
      { $0.representedObject as? String == action }
    }
    func doing(_ selectors: String...) -> (NSMenuItem) -> Bool {
      { item in item.action.map { selectors.contains(NSStringFromSelector($0)) } ?? false }
    }
    let quit = take(doing("terminate:"))
    let groups: [[NSMenuItem?]] = [
      [take(named("addPhone")), take(named("customize")), take { $0.keyEquivalent == "," }],
      [take { $0.tag == 7301 }, take(doing("showAbout:", "orderFrontStandardAboutPanel:"))],
      [take { $0.submenu != nil && $0.submenu === NSApp.servicesMenu } ?? take { $0.title == "Services" }],
      [take(doing("hide:")), take(doing("hideOtherApplications:")), take(doing("unhideAllApplications:"))],
    ] + [rows.map { Optional($0) }, [quit]]
    menu.removeAllItems()
    for group in groups.map({ $0.compactMap { $0 } }) where !group.isEmpty {
      if menu.numberOfItems > 0 { menu.addItem(.separator()) }
      for item in group { menu.addItem(item) }
    }
  }
}

/// A ⌘ key another app posts, made whole for Flutter.
///
/// Dictation tools, clipboard managers and text expanders paste by posting ⌘V with the Command flag alone. A typed one
/// also says which Command key is down, and Flutter reads only that: it took the posted V for a V without Command, and
/// nothing pasted (flutter/flutter#184571). With the left key named, it is a typed ⌘V to every pane and field.
enum PostedKeys {
  /// Each modifier's flag, the bits that name its two keys, and the left one's (NX_DEVICE…KEYMASK in IOKit).
  private static let modifiers: [(flag: NSEvent.ModifierFlags, keys: UInt, left: UInt)] = [
    (.command, 0x18, 0x8), (.shift, 0x6, 0x2), (.option, 0x60, 0x20), (.control, 0x2001, 0x1),
  ]

  /// [event], with a key named for each modifier that names none, so a posted ⇧⌘V is not taken for ⌘V. Only with
  /// Command: posted text has none, and arrives as it is.
  static func completed(_ event: NSEvent) -> NSEvent {
    guard event.type == .keyDown, event.modifierFlags.contains(.command) else { return event }
    let flags = event.modifierFlags.rawValue
    let named = modifiers.reduce(flags) { all, modifier in
      event.modifierFlags.contains(modifier.flag) && flags & modifier.keys == 0 ? all | modifier.left : all
    }
    guard named != flags else { return event }
    return NSEvent.keyEvent(
      with: .keyDown, location: event.locationInWindow, modifierFlags: .init(rawValue: named),
      timestamp: event.timestamp, windowNumber: event.windowNumber, context: nil,
      characters: event.characters ?? "", charactersIgnoringModifiers: event.charactersIgnoringModifiers ?? "",
      isARepeat: event.isARepeat, keyCode: event.keyCode) ?? event
  }

  /// Completes the keys that reach Flutter in [window]. A web page and a native field read a posted key right as it
  /// is, so theirs are left alone.
  static func watch(_ window: NSWindow, inFlutter: @escaping () -> Bool) -> Any? {
    NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak window] event in
      window.map { forWindow($0, event, inFlutter: inFlutter()) } ?? event
    }
  }

  static func forWindow(_ window: NSWindow, _ event: NSEvent, inFlutter: Bool) -> NSEvent {
    inFlutter && (event.window ?? NSApp.keyWindow) === window ? completed(event) : event
  }
}

/// Capture now, even if an earlier TIFF is still converting. Only the owned
/// data crosses to the converter, so a later Copy cannot replace it there.
enum ClipboardPicture {
  enum Answer {
    case text(String), png(Data), empty, timedOut, failed
  }

  private enum Snapshot {
    case ready(Answer), tiff(Data)
  }

  private static let worker = DispatchQueue(label: "harness.clipboard.png", qos: .userInitiated)
  private static var converting = 0

  static func read(_ board: NSPasteboard, includeText: Bool, reply: @escaping (Answer) -> Void) {
    let revision = board.changeCount
    ClipboardReader.read(board, body: { items -> Snapshot in
      if includeText, let text = ClipboardReader.text(items), !text.isEmpty {
        return .ready(.text(text))
      }
      for item in items {
        if let png = item.data(.png) { return .ready(.png(png)) }
      }
      for item in items {
        if let tiff = item.data(.tiff) { return .tiff(tiff) }
      }
      return .ready(.empty)
    }, done: { result in
      guard case .value(let snapshot) = result else {
        reply(.timedOut)
        return
      }
      guard board.changeCount == revision else {
        reply(.failed)
        return
      }
      switch snapshot {
      case .ready(let answer): reply(answer)
      case .tiff(let data): convert(data, reply: reply)
      }
    })
  }

  static func convert(_ tiff: Data, reply: @escaping (Answer) -> Void) {
    guard converting < 2 else {
      reply(.failed)
      return
    }
    converting += 1
    worker.async {
      let png = autoreleasepool {
        NSBitmapImageRep(data: tiff)?.representation(using: .png, properties: [:])
      }
      DispatchQueue.main.async {
        converting -= 1
        reply(png.map(Answer.png) ?? .failed)
      }
    }
  }
}

/// Pass a retargeted Edit command on only when its original target can act.
/// AppKit validates the menu's new action, so ask again about copy: or paste:.
enum MenuBarEdit {
  /// `target` nil is the first responder's chain, as for `NSApp.sendAction`.
  static func send(to target: Any? = nil, from sender: Any?, action: String = "copy:") {
    let selector = NSSelectorFromString(action)
    guard let receiver = NSApp.target(forAction: selector, to: target, from: sender) as AnyObject? else { return }
    // Ask about the original action, as AppKit would before the item was retargeted.
    let item = (sender as? NSMenuItem)?.copy() as? NSMenuItem ?? NSMenuItem()
    item.action = selector
    // AppKit's order: validateMenuItem:, else validateUserInterfaceItem:, else able.
    let able = receiver.validateMenuItem?(item) ?? receiver.validateUserInterfaceItem?(item) ?? true
    if able { NSApp.sendAction(selector, to: receiver, from: sender) }
  }
}
