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

  /// A stuck owner holds one thread for each read of it, so no more than this many wait at once.
  private static let maxReadsOut = 4
  private(set) static var readsOut = 0

  /// Whether [pasteboard] says it holds text. It asks for the type and never for the text, which could wait.
  static func hasText(_ pasteboard: NSPasteboard) -> Bool {
    pasteboard.availableType(from: [.string]) != nil
  }

  /// Runs [body] with what [pasteboard] holds on a background thread, and calls [done] once, on main: with its value,
  /// or timed out after [limit] seconds, or at once when too many reads wait already.
  ///
  /// A read given up on goes on: once the owner has answered, the pasteboard keeps the answer for the next read.
  static func read<Value>(
    _ pasteboard: NSPasteboard,
    limit: TimeInterval = 2,
    body: @escaping ([Item]) -> Value,
    done: @escaping (Answer<Value>) -> Void
  ) {
    guard readsOut < maxReadsOut else {
      DispatchQueue.main.async { done(.timedOut) }
      return
    }
    readsOut += 1
    var answered = false
    let answer = { (answer: Answer<Value>) in
      if answered { return }
      answered = true
      done(answer)
    }
    let name = pasteboard.name
    DispatchQueue.main.asyncAfter(deadline: .now() + limit) { answer(.timedOut) }
    DispatchQueue.global(qos: .userInitiated).async {
      let value = autoreleasepool { body(items(name)) }
      DispatchQueue.main.async {
        readsOut -= 1
        answer(.value(value))
      }
    }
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
