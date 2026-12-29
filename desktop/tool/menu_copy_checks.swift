// Appended to the production AppKit source by check_native_window.sh --menu-copy.
// Edit ▸ Copy passes copy: on only to a target that says it can copy now (#6081). Every pasteboard here is a
// private one, so the checks never change the person's clipboard; no Flutter engine or window is needed.
private struct MenuCopyCheckFailure: Error { let message: String }
private var menuCopyCheckCount = 0
private func checkMenuCopy(_ condition: @autoclosure () -> Bool, _ message: String) throws {
  guard condition() else { throw MenuCopyCheckFailure(message: message) }
  menuCopyCheckCount += 1
}

/// A text field as Flutter's input view is one: an NSTextView, asked by AppKit's own validation, whose copy:
/// writes its selection, an empty one too, over the clipboard. Only the pasteboard it writes to is its own.
private final class MenuCopyCheckField: NSTextView {
  var board: NSPasteboard!
  override func validateMenuItem(_ item: NSMenuItem) -> Bool {
    if item.action == NSSelectorFromString("paste:") {
      return isEditable && board.string(forType: .string) != nil
    }
    return super.validateMenuItem(item)
  }
  override func paste(_ sender: Any?) {
    string = board.string(forType: .string) ?? ""
  }
  override func copy(_ sender: Any?) {
    board.clearContents()
    board.setString((string as NSString).substring(with: selectedRange()), forType: .string)
  }
}

/// A target that validates nothing, which AppKit's menu counts as able.
private final class MenuCopyCheckPlainTarget: NSResponder {
  var board: NSPasteboard!
  @objc func copy(_ sender: Any?) {
    board.clearContents()
    board.setString("plain", forType: .string)
  }
}

let menuCopyCheckApp = NSApplication.shared
menuCopyCheckApp.setActivationPolicy(.prohibited)
let menuCopyBoard = NSPasteboard(name: NSPasteboard.Name("harness.menu-copy-check.\(UUID().uuidString)"))
defer { menuCopyBoard.releaseGlobally() }
do {
  // The retargeted Copy item runs copyFromMenuBar: instead of copy:.
  let item = NSMenuItem(title: "Copy", action: NSSelectorFromString("copyFromMenuBar:"), keyEquivalent: "")
  let field = MenuCopyCheckField(frame: NSRect(x: 0, y: 0, width: 200, height: 20))
  field.board = menuCopyBoard
  field.string = "chosen text"

  menuCopyBoard.clearContents()
  menuCopyBoard.setString("copied before", forType: .string)
  field.setSelectedRange(NSRange(location: 4, length: 0))
  MenuBarEdit.send(to: field, from: item)
  try checkMenuCopy(menuCopyBoard.string(forType: .string) == "copied before",
    "a field with nothing chosen leaves the clipboard as it was, got \(String(describing: menuCopyBoard.string(forType: .string)))")

  field.setSelectedRange(NSRange(location: 0, length: 6))
  MenuBarEdit.send(to: field, from: item)
  try checkMenuCopy(menuCopyBoard.string(forType: .string) == "chosen",
    "a field's chosen text is copied, got \(String(describing: menuCopyBoard.string(forType: .string)))")

  let paste = NSMenuItem(title: "Paste", action: NSSelectorFromString("pasteFromMenuBar:"), keyEquivalent: "")
  field.string = "before"
  MenuBarEdit.send(to: field, from: paste, action: "paste:")
  try checkMenuCopy(field.string == "chosen", "a native field gets its own paste")
  field.isEditable = false
  field.string = "read only"
  MenuBarEdit.send(to: field, from: paste, action: "paste:")
  try checkMenuCopy(field.string == "read only", "a read-only native field cannot paste")

  let plain = MenuCopyCheckPlainTarget()
  plain.board = menuCopyBoard
  MenuBarEdit.send(to: plain, from: item)
  try checkMenuCopy(menuCopyBoard.string(forType: .string) == "plain",
    "a target that validates nothing is sent copy:, as AppKit's menu sends it")

  // Nothing in this process answers copy: (no key window, no delegate): nothing happens and nothing breaks.
  menuCopyBoard.clearContents()
  menuCopyBoard.setString("copied before", forType: .string)
  MenuBarEdit.send(from: item)
  try checkMenuCopy(menuCopyBoard.string(forType: .string) == "copied before",
    "with no target the clipboard is left as it was")

  print("Menu copy: \(menuCopyCheckCount) checks passed")
} catch {
  let message = (error as? MenuCopyCheckFailure)?.message ?? String(describing: error)
  FileHandle.standardError.write(Data("Menu copy check failed: \(message)\n".utf8))
  exit(1)
}
