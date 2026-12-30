import Cocoa
import WebKit

/// Canonical logical strokes match Dart's KeyStroke. No QWERTY letter table:
/// AppKit translates the event through the current keyboard layout.
struct HarnessKeyStroke: Hashable {
  let key: String
  let modifiers: NSEvent.ModifierFlags
  static let modifierMask: NSEvent.ModifierFlags = [.control, .option, .command, .shift]
  static let named: Set<String> = ["enter", "escape", "left", "right", "up", "down",
    "pageup", "pagedown", "home", "end", "delete", "backspace", "tab", "space",
    "comma", "period", "slash", "backslash", "semicolon", "quote", "backquote",
    "bracketleft", "bracketright", "minus", "equal", "insert"]

  init?(_ canonical: String) {
    let pieces = canonical.split(separator: "+", omittingEmptySubsequences: false).map(String.init)
    guard let last = pieces.last, Self.validKey(last), pieces.count <= 5 else { return nil }
    var flags: NSEvent.ModifierFlags = []
    for part in pieces.dropLast() {
      let flag: NSEvent.ModifierFlags
      switch part {
      case "ctrl": flag = .control
      case "alt": flag = .option
      case "cmd": flag = .command
      case "shift": flag = .shift
      default: return nil
      }
      guard !flags.contains(flag) else { return nil }
      flags.insert(flag)
    }
    key = last
    modifiers = flags
  }

  private init(key: String, modifiers: NSEvent.ModifierFlags) {
    self.key = key
    self.modifiers = modifiers.intersection(Self.modifierMask)
  }

  func hash(into hasher: inout Hasher) {
    hasher.combine(key)
    hasher.combine(modifiers.rawValue)
  }

  var canonical: String {
    var parts: [String] = []
    if modifiers.contains(.control) { parts.append("ctrl") }
    if modifiers.contains(.option) { parts.append("alt") }
    if modifiers.contains(.command) { parts.append("cmd") }
    if modifiers.contains(.shift) { parts.append("shift") }
    return (parts + [key]).joined(separator: "+")
  }

  private static func validKey(_ key: String) -> Bool {
    if named.contains(key) { return true }
    if key.count == 1, let value = key.unicodeScalars.first?.value {
      return (97...122).contains(value) || (48...57).contains(value)
    }
    guard key.first == "f", let number = Int(key.dropFirst()) else { return false }
    return (1...24).contains(number) && key == "f\(number)"
  }

  private static let characterNames: [String: String] = [
      "\r": "enter", "\u{3}": "enter", "\u{1b}": "escape", "\u{7f}": "backspace",
      "\u{8}": "backspace", "\t": "tab", "\u{19}": "tab", " ": "space",
      ",": "comma", ".": "period", "/": "slash", "\\": "backslash",
      ";": "semicolon", "'": "quote", "`": "backquote", "[": "bracketleft",
      "]": "bracketright", "-": "minus", "=": "equal",
      "\u{f700}": "up", "\u{f701}": "down", "\u{f702}": "left", "\u{f703}": "right",
      "\u{f727}": "insert", "\u{f728}": "delete", "\u{f729}": "home",
      "\u{f72b}": "end", "\u{f72c}": "pageup", "\u{f72d}": "pagedown",
  ]

  static func fromCharacters(_ characters: String, modifiers: NSEvent.ModifierFlags) -> Self? {
    let lowered = characters.lowercased()
    let key: String
    if let scalar = characters.unicodeScalars.first, characters.unicodeScalars.count == 1,
       (0xf704...0xf71b).contains(scalar.value) {
      key = "f\(scalar.value - 0xf704 + 1)"
    } else {
      key = characterNames[characters] ?? lowered
    }
    guard validKey(key) else { return nil }
    return Self(key: key, modifiers: modifiers)
  }

  static func fromEvent(_ event: NSEvent) -> Self? {
    guard event.type == .keyDown || event.type == .keyUp else { return nil }
    // An arrow, Home or F5 by its function-key character: the layout's translation gives an arrow as a control
    // character (U+001C for left), no key here.
    if let named = event.charactersIgnoringModifiers, let scalar = named.unicodeScalars.first,
       named.unicodeScalars.count == 1, (0xf700...0xf8ff).contains(scalar.value) {
      return fromCharacters(named, modifiers: event.modifierFlags)
    }
    // Remove Shift/Option from translation, but keep them in the stroke. This
    // resolves Shift-1 through the user's layout without treating '!' as a key.
    guard let text = event.characters(byApplyingModifiers: event.modifierFlags.intersection(.command))
      ?? event.charactersIgnoringModifiers else { return nil }
    return fromCharacters(text, modifiers: event.modifierFlags)
  }

  var menuEquivalent: String {
    let special: [String: String] = [
      "enter": "\r", "escape": "\u{1b}", "backspace": "\u{8}", "tab": "\t", "space": " ",
      "comma": ",", "period": ".", "slash": "/", "backslash": "\\", "semicolon": ";",
      "quote": "'", "backquote": "`", "bracketleft": "[", "bracketright": "]", "minus": "-", "equal": "=",
      "up": "\u{f700}", "down": "\u{f701}", "left": "\u{f702}", "right": "\u{f703}",
      "insert": "\u{f727}", "delete": "\u{f728}", "home": "\u{f729}", "end": "\u{f72b}",
      "pageup": "\u{f72c}", "pagedown": "\u{f72d}",
    ]
    if let value = special[key] { return value }
    if key.first == "f", let number = Int(key.dropFirst()), (1...24).contains(number) {
      return String(UnicodeScalar(0xf704 + number - 1)!)
    }
    return key
  }
}

struct HarnessNativeBinding {
  let keys: [HarnessKeyStroke]
  let command: String
  let hint: String
  let repeatable: Bool
  let menuAction: String?
}

private final class HarnessKeyNode {
  var binding: HarnessNativeBinding?
  var children: [HarnessKeyStroke: HarnessKeyNode] = [:]
}

/// Reject a malformed snapshot as a whole, leaving the caller's last good map.
/// Defaults and overrides are already resolved in Dart, including unbinding.
final class HarnessNativeKeymap {
  static let contexts: Set<String> = ["workspace", "terminal", "picker", "project"]
  private var roots: [String: HarnessKeyNode] = [:]
  private(set) var bindings: [String: [HarnessNativeBinding]] = [:]
  /// The only first strokes handed to Flutter, when Dart names them: before a
  /// workspace (signed out) just Close Tab's, so Settings hears ⌘W while ⌘,
  /// ⌘H and ⌘M keep their menu rows. Nil hands over every binding's first
  /// stroke, as the workspace wants.
  private(set) var inputStrokes: Set<HarnessKeyStroke>?

  init?(_ payload: [String: Any]) {
    guard payload["version"] as? Int == 1,
          let contexts = payload["contexts"] as? [String: Any],
          Set(contexts.keys) == Self.contexts else { return nil }
    for (context, raw) in contexts {
      guard let rows = raw as? [[String: Any]], rows.count <= 640 else { return nil }
      let root = HarnessKeyNode()
      var parsed: [HarnessNativeBinding] = []
      for row in rows {
        guard let keys = row["keys"] as? [String], (1...4).contains(keys.count),
              let command = row["command"] as? String, !command.isEmpty, command.utf8.count <= 120,
              let hint = row["hint"] as? String, hint.utf8.count <= 160,
              let repeatable = row["repeatable"] as? Bool else { return nil }
        let strokes = keys.compactMap(HarnessKeyStroke.init)
        guard strokes.count == keys.count else { return nil }
        let binding = HarnessNativeBinding(keys: strokes, command: command, hint: hint,
          repeatable: repeatable, menuAction: row["menuAction"] as? String)
        var node = root
        for stroke in strokes {
          guard node.binding == nil else { return nil }
          if node.children[stroke] == nil { node.children[stroke] = HarnessKeyNode() }
          node = node.children[stroke]!
        }
        guard node.children.isEmpty && node.binding == nil else { return nil }
        node.binding = binding
        parsed.append(binding)
      }
      roots[context] = root
      bindings[context] = parsed
    }
    if let raw = payload["input"] {
      guard let keys = raw as? [String], keys.count <= 16 else { return nil }
      let strokes = keys.compactMap(HarnessKeyStroke.init)
      guard strokes.count == keys.count else { return nil }
      inputStrokes = Set(strokes)
    }
  }

  func match(_ keys: [HarnessKeyStroke], context: String) -> (binding: HarnessNativeBinding?, prefix: Bool) {
    guard var node = roots[context] else { return (nil, false) }
    for key in keys {
      guard let child = node.children[key] else { return (nil, false) }
      node = child
    }
    return (node.binding, !node.children.isEmpty)
  }

  func hint(for command: String, context: String) -> String? {
    bindings[context]?.first(where: { $0.command == command })?.hint
  }

  /// Only explicitly identified Harness rows change. AppKit's Edit, Window,
  /// Services and font-size commands retain their native ownership.
  func applyMenuKeys(to menu: NSMenu, context: String) {
    let resolved = bindings[context] ?? []
    for item in menu.items {
      if let identifier = item.identifier?.rawValue,
         identifier.hasPrefix(HarnessKeymapMenu.actionPrefix) {
        let action = String(identifier.dropFirst(HarnessKeymapMenu.actionPrefix.count))
        let binding = resolved.first(where: { $0.menuAction == action })
        let key = binding?.keys.count == 1 ? binding?.keys.first : nil
        item.keyEquivalent = key?.menuEquivalent ?? ""
        item.keyEquivalentModifierMask = key?.modifiers ?? []
        // Menu equivalents show single chords. Longer sequences remain in
        // Keyboard Shortcuts; hovering a menu row adds no duplicate hint.
        item.toolTip = nil
      }
      if let submenu = item.submenu { applyMenuKeys(to: submenu, context: context) }
    }
  }
}

/// Display the effective native shortcuts without dispatching them ahead of
/// the focused Flutter input. The union of first strokes is deliberate: the
/// synchronous Dart focus context, not an asynchronous menu snapshot, decides
/// whether a terminal-only override or unbinding applies to this event. A page
/// with the keyboard has no Flutter input to defer to: its window asks
/// [takesPageKey] instead.
final class HarnessKeymapMenu: NSMenu {
  static let actionPrefix = "harness.keymap."
  weak var ownerWindow: NSWindow?
  private var inputStrokes: Set<HarnessKeyStroke> = []
  /// Keys while a page has the keyboard: WKWebView is a native responder, so they never reach Flutter's keymap.
  private var pageKeys: HarnessNativeKeyDispatch?
  private var keymap: HarnessNativeKeymap?
  /// Runs a command as Flutter's keymap would: keymapCommand to Dart.
  var dispatchViewerCommand: ((String) -> Bool)?

  /// The web view [responder] is, or is inside: that page has the keyboard.
  static func page(holding responder: NSResponder?) -> WKWebView? {
    var view = responder as? NSView
    while let current = view {
      if let page = current as? WKWebView { return page }
      view = current.superview
    }
    return nil
  }

  static func replacing(_ previous: NSMenu) -> HarnessKeymapMenu {
    let menu = HarnessKeymapMenu(title: previous.title)
    menu.autoenablesItems = previous.autoenablesItems
    menu.delegate = previous.delegate
    // Retain the actual submenu objects: NSApp's Services/Windows references
    // and AppKit's first-responder targets must continue to point at them.
    for item in previous.items {
      previous.removeItem(item)
      menu.addItem(item)
    }
    return menu
  }

  func update(_ map: HarnessNativeKeymap, window: NSWindow) {
    keymap = map
    if let pageKeys { pageKeys.update(map) } else { pageKeys = HarnessNativeKeyDispatch(map) }
    ownerWindow = window
    inputStrokes = map.inputStrokes
      ?? Set(map.bindings.values.flatMap { $0.compactMap { $0.keys.first } })
  }

  func defersToInput(_ event: NSEvent) -> Bool {
    guard let ownerWindow, (event.window ?? NSApp.keyWindow) === ownerWindow,
          let stroke = HarnessKeyStroke.fromEvent(event) else { return false }
    return inputStrokes.contains(stroke)
  }

  override func performKeyEquivalent(with event: NSEvent) -> Bool {
    // A page with the keyboard: its window asked the keymap first ([takesPageKey]), so the rest are the menu's
    // own (Hide, Undo, Full Screen), and none is Flutter's.
    if Self.page(holding: ownerWindow?.firstResponder) == nil && defersToInput(event) { return false }
    return super.performKeyEquivalent(with: event)
  }

  private static let arrows: Set<String> = ["left", "right", "up", "down"]

  /// The tab keys without Cmd: when bound they run before the page, as ⌘ keys that leave the pane do. A page never
  /// hands Tab back (WebKit keeps it for its own focus moves), so page-first they would never switch a tab. Empty
  /// this set to make them the page's first again.
  private static let tabKeysBeforePage: Set<HarnessKeyStroke> = [HarnessKeyStroke("ctrl+tab")!,
                                                                 HarnessKeyStroke("ctrl+shift+tab")!]

  /// A key while [page] has the keyboard, in the workspace's keymap, the terminal's find left out. [ahead], before
  /// the page sees it: a Cmd chord, as from a terminal, or any stroke once a sequence began, a plain letter too.
  /// Otherwise the page left it: a chord without Cmd or a ⌘ or ⇧⌘ arrow, which a page's editor may use first. True
  /// when the keymap took it: its command ran, or a sequence goes on or ended.
  func takesPageKey(_ event: NSEvent, page: WKWebView, ahead: Bool) -> Bool {
    guard let pageKeys else { return false }
    let stroke = HarnessKeyStroke.fromEvent(event)
    // A chord without Cmd, or a text field's own Cmd arrow (⌘ to the line's end, ⇧⌘ choosing to it, as a Flutter
    // field keeps them), is the page's first. ⌥⌘ arrows switch tabs: they leave the page, so they stay Harness's.
    let fieldArrow = Self.arrows.contains(stroke?.key ?? "")
      && [[.command], [.command, .shift]].contains(stroke?.modifiers ?? [])
    let tabKey = stroke.map(Self.tabKeysBeforePage.contains) == true
    let pageFirst = (!event.modifierFlags.contains(.command) && !tabKey) || fieldArrow
    guard ahead ? !pageFirst || !pageKeys.pending.isEmpty : pageFirst else { return false }
    // A terminal's find has no terminal from a page: a lone chord is the page's, its own find. A sequence's last
    // stroke is the keymap's, as any stroke of a sequence is, and runs nothing: never typed into the page, and its
    // release consumed with the rest.
    let isFind = { (command: String) in command.hasPrefix("terminal.find") }
    if pageKeys.pending.isEmpty, let stroke, let keymap,
       keymap.match([stroke], context: "workspace").binding.map({ isFind($0.command) }) == true {
      return false
    }
    let result = pageKeys.dispatch(stroke, keyCode: event.keyCode,
      repeated: event.isARepeat, composing: (page as? NSTextInputClient)?.hasMarkedText() == true,
      context: "workspace", owner: page, canExecute: { !isFind($0) })
    if let command = result.command { _ = dispatchViewerCommand?(command) }
    return result.handled
  }

  /// The keys left the page, or the window stopped being the key window: the sequence ends, the held keys are
  /// forgotten, as Flutter's KeymapHost does.
  func suspendPageKeys() {
    pageKeys?.suspend()
  }

  /// A key's release while a page has the keyboard: whether the keymap took its press.
  func releasesPageKey(_ keyCode: UInt16) -> Bool {
    pageKeys?.release(keyCode) ?? false
  }
}

/// Synchronous native-field dispatcher. Mirrors KeymapDispatch: cancelled or
/// failed prefixes are consumed, never replayed into the query or an agent.
final class HarnessNativeKeyDispatch {
  private var map: HarnessNativeKeymap
  private(set) var pending: [HarnessKeyStroke] = []
  private var pressed: Set<UInt16> = []
  private var owner: ObjectIdentifier?
  private var context: String?

  init(_ map: HarnessNativeKeymap) { self.map = map }
  func update(_ next: HarnessNativeKeymap) { map = next; cancel() }
  func cancel() { pending.removeAll(keepingCapacity: true); owner = nil; context = nil }
  func suspend() { cancel(); pressed.removeAll(keepingCapacity: true) }
  func release(_ keyCode: UInt16) -> Bool { pressed.remove(keyCode) != nil }

  func dispatch(_ stroke: HarnessKeyStroke?, keyCode: UInt16, repeated: Bool = false,
                modifier: Bool = false, composing: Bool = false, context: String,
                owner: AnyObject, canExecute: (String) -> Bool = { _ in true }) -> (handled: Bool, command: String?) {
    if composing { cancel(); return (false, nil) }
    let ownerID = ObjectIdentifier(owner)
    if !pending.isEmpty && (self.owner != ownerID || self.context != context) { cancel() }
    guard let stroke else {
      if !modifier && !pending.isEmpty { cancel(); pressed.insert(keyCode); return (true, nil) }
      return (false, nil)
    }
    if repeated && !pending.isEmpty { return (pressed.contains(keyCode), nil) }
    let wasPending = !pending.isEmpty
    if wasPending && stroke == HarnessKeyStroke("escape")! {
      cancel(); pressed.insert(keyCode); return (true, nil)
    }
    let sequence = pending + [stroke]
    let match = map.match(sequence, context: context)
    if match.prefix {
      pending = sequence; self.owner = ownerID; self.context = context
      pressed.insert(keyCode)
      return (true, nil)
    }
    cancel()
    if let binding = match.binding {
      pressed.insert(keyCode)
      return (true, canExecute(binding.command) && (!repeated || binding.repeatable) ? binding.command : nil)
    }
    if wasPending { pressed.insert(keyCode) }
    return (wasPending, nil)
  }
}
