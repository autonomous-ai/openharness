import Cocoa

/// Reads a pasteboard without holding the main thread, which Dart and Flutter's engine run on. An app may promise what
/// it copied and supply it only when asked, so a read waits for that app for as long as it takes.
///
/// A read never touches NSPasteboard off main: a pasteboard has one NSPasteboard in the whole app, and used by two
/// threads at once it crashes in its cache of types. Each read opens the pasteboard for itself instead, through the
/// Pasteboard Manager.
///
/// Called on main.
enum ClipboardReader {
  enum Answer<Value> {
    case value(Value)
    case timedOut
  }

  /// One of the things copied together, for the one read it was handed to.
  struct Item {
    fileprivate let pasteboard: Pasteboard
    fileprivate let id: PasteboardItemID

    /// This item as [type], or nil when it has none. Waits for the pasteboard's owner.
    func data(_ type: NSPasteboard.PasteboardType) -> Data? {
      var data: CFData?
      let status = PasteboardCopyItemFlavorData(pasteboard, id, type.rawValue as CFString, &data)
      return status == noErr ? data as Data? : nil
    }
  }

  /// A copy that is being read. Its reads go one after another on a thread of their own: Apple calls the Pasteboard
  /// Manager not thread safe, and a stuck owner then holds one thread, however often it is pasted from.
  private final class Copy {
    let board: NSPasteboard.Name
    let changeCount: Int
    let queue = DispatchQueue(label: "harness.clipboard.read", qos: .userInitiated)
    var reads = 0
    init(_ board: NSPasteboard.Name, _ changeCount: Int) { (self.board, self.changeCount) = (board, changeCount) }
  }

  private static var copies: [Copy] = []
  /// No more than this many reads wait for one copy, and no more than this many copies are waited for.
  /// A place always comes free: macOS itself gives up on an owner 60 s after it was asked for a type.
  private static let most = 4

  /// Whether [pasteboard] says it holds text. It asks for the type and never for the text, which could wait.
  static func hasText(_ pasteboard: NSPasteboard) -> Bool {
    pasteboard.availableType(from: [.string]) != nil
  }

  /// Runs [body] with what [pasteboard] holds on a background thread, and calls [done] once, on main: with its value,
  /// or timed out after [limit] seconds, or at once when too many reads wait already. Runs [body] again when something
  /// else was copied meanwhile: it may have seen a part of each.
  ///
  /// A read given up on goes on: once the owner has answered, the pasteboard keeps the answer for the next read.
  static func read<Value>(
    _ pasteboard: NSPasteboard,
    limit: TimeInterval = 2,
    body: @escaping ([Item]) -> Value,
    done: @escaping (Answer<Value>) -> Void
  ) {
    var answered = false
    let answer = { (answer: Answer<Value>) in
      if answered { return }
      answered = true
      done(answer)
    }
    func start() {
      guard let copy = take(pasteboard) else {
        DispatchQueue.main.async { answer(.timedOut) }
        return
      }
      copy.queue.async {
        let value = autoreleasepool { body(items(copy.board)) }
        DispatchQueue.main.async {
          copy.reads -= 1
          if copy.reads == 0 { copies.removeAll { $0 === copy } }
          if !answered, pasteboard.changeCount != copy.changeCount { return start() }
          answer(.value(value))
        }
      }
    }
    start()
    DispatchQueue.main.asyncAfter(deadline: .now() + limit) { answer(.timedOut) }
  }

  /// The copy [pasteboard] holds, with one more read of it, or nil when too many wait already.
  private static func take(_ pasteboard: NSPasteboard) -> Copy? {
    let (board, changeCount) = (pasteboard.name, pasteboard.changeCount)
    var copy = copies.first { $0.board == board && $0.changeCount == changeCount }
    if copy == nil, copies.count < most {
      copy = Copy(board, changeCount)
      copies.append(copy!)
    }
    guard let copy, copy.reads < most else { return nil }
    copy.reads += 1
    return copy
  }

  /// The text of [items] as NSPasteboard's `string(forType: .string)` gives it: one line for each item that has text.
  static func text(_ items: [Item]) -> String? {
    let texts = items.compactMap { item in
      item.data(.string).map { String(data: $0, encoding: .utf8) }
        // Text put there as UTF-16 alone, and rich text, which the system hands over as this.
        ?? item.data(.init("public.utf16-external-plain-text")).map { String(data: $0, encoding: .utf16) }
        ?? nil
    }
    return texts.isEmpty ? nil : texts.joined(separator: "\n")
  }

  /// The paths of the files among [items], in the order they were copied.
  static func filePaths(_ items: [Item]) -> [String] {
    items.compactMap { item in
      item.data(.fileURL).flatMap { URL(dataRepresentation: $0, relativeTo: nil)?.path }
    }
  }

  private static func items(_ name: NSPasteboard.Name) -> [Item] {
    var opened: Pasteboard?
    guard PasteboardCreate(name.rawValue as CFString, &opened) == noErr, let pasteboard = opened else { return [] }
    PasteboardSynchronize(pasteboard)
    var count = 0
    PasteboardGetItemCount(pasteboard, &count)
    return (0..<count).compactMap { index in
      var id: PasteboardItemID?
      PasteboardGetItemIdentifier(pasteboard, index + 1, &id)
      return id.map { Item(pasteboard: pasteboard, id: $0) }
    }
  }
}
