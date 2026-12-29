// Appended to the production AppKit source by check_native_window.sh --posted-keys.
// A ⌘V another app posts has the Command flag and neither of the bits that say which Command key (#2149). Flutter
// reads only those bits. The events and windows are the check's own: nothing is posted, shown or pasted.
private struct PostedKeysCheckFailure: Error { let message: String }
private var postedKeysCheckCount = 0
private func checkPostedKeys(_ condition: @autoclosure () -> Bool, _ message: String) throws {
  guard condition() else { throw PostedKeysCheckFailure(message: message) }
  postedKeysCheckCount += 1
}

/// The bits that name a modifier's key: NX_DEVICE…KEYMASK in IOKit, all but the last read by Flutter.
private let leftControl: UInt = 0x1, leftShift: UInt = 0x2, rightShift: UInt = 0x4, leftCommand: UInt = 0x8
private let rightCommand: UInt = 0x10, leftOption: UInt = 0x20, rightOption: UInt = 0x40, rightControl: UInt = 0x2000
private func sides(_ event: NSEvent) -> UInt { event.modifierFlags.rawValue & 0x207F }

let postedKeysCheckApp = NSApplication.shared
postedKeysCheckApp.setActivationPolicy(.prohibited)
do {
  let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 100, height: 100), styleMask: [.titled],
    backing: .buffered, defer: false)
  func key(_ characters: String, plain: String? = nil, _ flags: NSEvent.ModifierFlags, sides: UInt = 0,
    repeated: Bool = false, type: NSEvent.EventType = .keyDown) -> NSEvent {
    NSEvent.keyEvent(
      with: type, location: NSPoint(x: 3, y: 4), modifierFlags: .init(rawValue: flags.rawValue | sides),
      timestamp: 5, windowNumber: window.windowNumber, context: nil, characters: characters,
      charactersIgnoringModifiers: plain ?? characters, isARepeat: repeated, keyCode: 9)!
  }

  // As the tools make it: the key alone, with the general flag.
  let cg = CGEvent(keyboardEventSource: CGEventSource(stateID: .privateState), virtualKey: 9, keyDown: true)!
  cg.flags = .maskCommand
  let made = NSEvent(cgEvent: cg)!
  try checkPostedKeys(made.modifierFlags.contains(.command) && sides(made) == 0,
    "a posted ⌘V names no Command key, got \(String(made.modifierFlags.rawValue, radix: 16))")
  try checkPostedKeys(sides(PostedKeys.completed(made)) == leftCommand, "a posted ⌘V gets the left Command key")

  let posted = key("v", plain: "м", .command, repeated: true), whole = PostedKeys.completed(posted)
  try checkPostedKeys(sides(whole) == leftCommand && whole.modifierFlags.contains(.command), "so does one on a window")
  try checkPostedKeys(whole.type == .keyDown && whole.keyCode == 9 && whole.characters == "v"
    && whole.charactersIgnoringModifiers == "м" && whole.isARepeat && whole.timestamp == 5
    && whole.windowNumber == window.windowNumber && whole.locationInWindow == NSPoint(x: 3, y: 4),
    "and is the same key in all else")
  try checkPostedKeys(PostedKeys.completed(whole) === whole, "a completed key is not touched again")

  // ⇧⌘V must not reach Flutter as ⌘V.
  try checkPostedKeys(
    sides(PostedKeys.completed(key("V", [.command, .shift]))) == leftCommand | leftShift, "a posted ⇧⌘V keeps its Shift")
  try checkPostedKeys(sides(PostedKeys.completed(key("v", [.command, .option, .control])))
    == leftCommand | leftOption | leftControl, "a posted ⌃⌥⌘V keeps its Option and Control")
  try checkPostedKeys(sides(PostedKeys.completed(key("V", [.command, .shift], sides: rightShift)))
    == leftCommand | rightShift, "a Shift key that is named stays that one")

  for (name, event) in [
    ("a typed ⌘V", key("v", .command, sides: leftCommand)),
    ("one with the right Command key", key("v", .command, sides: rightCommand)),
    ("one with the right Shift, Option and Control keys",
      key("V", [.command, .shift, .option, .control], sides: rightCommand | rightShift | rightOption | rightControl)),
    ("a plain V", key("v", [])), ("a posted ⇧V, which is text", key("V", .shift)),
  ] {
    try checkPostedKeys(PostedKeys.completed(event) === event, "\(name) is left as it is")
  }

  let other = NSWindow(contentRect: window.frame, styleMask: [.titled], backing: .buffered, defer: false)
  let bare = key("v", .command)
  try checkPostedKeys(sides(PostedKeys.forWindow(window, bare, inFlutter: true)) == leftCommand,
    "a posted ⌘V in the app's window is completed")
  try checkPostedKeys(PostedKeys.forWindow(window, bare, inFlutter: false) === bare,
    "a web page or a native field gets it as it was posted")
  try checkPostedKeys(PostedKeys.forWindow(other, bare, inFlutter: true) === bare, "another window's keys are left alone")

  print("Posted keys: \(postedKeysCheckCount) checks passed")
} catch {
  let message = (error as? PostedKeysCheckFailure)?.message ?? String(describing: error)
  FileHandle.standardError.write(Data("Posted keys check failed: \(message)\n".utf8))
  exit(1)
}
