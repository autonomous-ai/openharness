// Appended to ClipboardReader.swift by check_native_window.sh --clipboard-reader. Each case has a pasteboard of its own
// name, never the general one, and an owner that is another process: this check started again with --owner. An owner
// in the reader's own process answers differently from another app. The cases run side by side on main's run loop.

private var clipboardCheckCount = 0
private var clipboardOwners: [ClipboardOwner] = []

private func failClipboard(_ message: String) -> Never {
  FileHandle.standardError.write(Data("clipboard reader: \(message)\n".utf8))
  clipboardOwners.forEach { $0.end() }
  exit(1)
}

private func privatePasteboard() -> NSPasteboard {
  NSPasteboard(name: NSPasteboard.Name("harness-clipboard-check-\(UUID().uuidString)"))
}

private func checkClipboard(_ condition: Bool, _ message: @autoclosure () -> String) {
  guard condition else { failClipboard(message()) }
  clipboardCheckCount += 1
}

private func uptimeMs() -> Double { Double(clock_gettime_nsec_np(CLOCK_UPTIME_RAW)) / 1e6 }

/// The owner's side: it promises text and supplies it [delay] seconds after it is asked for.
private final class LateText: NSObject, NSPasteboardItemDataProvider {
  let delay: Double
  init(_ delay: Double) { self.delay = delay }
  func pasteboard(
    _ pasteboard: NSPasteboard?, item: NSPasteboardItem, provideDataForType type: NSPasteboard.PasteboardType
  ) {
    Thread.sleep(forTimeInterval: delay)
    item.setString("copied text", forType: type)
  }
}

/// Runs as the owner of the pasteboard [name] until the check closes this process's input or ends.
private func ownClipboard(_ name: String, delay: Double) -> Never {
  let pasteboard = NSPasteboard(name: NSPasteboard.Name(name))
  let text = LateText(delay)
  let item = NSPasteboardItem()
  item.setDataProvider(text, forTypes: [.string])
  pasteboard.clearContents()
  pasteboard.writeObjects([item])
  Thread.detachNewThread {
    _ = FileHandle.standardInput.readDataToEndOfFile()
    exit(0)
  }
  FileHandle.standardOutput.write(Data("ready\n".utf8))
  while true { withExtendedLifetime(text) { RunLoop.main.run(until: .distantFuture) } }
}

/// A private pasteboard and the process that owns it.
private final class ClipboardOwner {
  let pasteboard = privatePasteboard()
  private let process = Process()
  private let input = Pipe()

  init(delay: Double) {
    let output = Pipe()
    process.executableURL = Bundle.main.executableURL
    process.arguments = ["--owner", pasteboard.name.rawValue, String(delay)]
    process.standardInput = input
    process.standardOutput = output
    do { try process.run() } catch { failClipboard("the owner did not start: \(error)") }
    clipboardOwners.append(self)
    // Returns once the owner has written, or empty when it ended instead.
    checkClipboard(!output.fileHandleForReading.availableData.isEmpty, "the owner took its pasteboard")
  }

  func end() {
    try? input.fileHandleForWriting.close()
    process.waitUntilExit()
    pasteboard.releaseGlobally()
  }
}

/// What reads answered with, in order. Only main touches it.
@MainActor private final class ClipboardAnswers {
  private(set) var count = 0
  func add() { count += 1 }
}

private func isTimedOut(_ answer: ClipboardReader.Answer<String?>) -> Bool {
  if case .timedOut = answer { return true }
  return false
}

private func text(_ answer: ClipboardReader.Answer<String?>) -> String? {
  if case .value(let text) = answer { return text }
  return nil
}

/// Reads [pasteboard]'s text, and counts every call of done in [answers].
@MainActor private func readText(
  _ pasteboard: NSPasteboard, limit: TimeInterval? = nil, _ answers: ClipboardAnswers
) async -> (answer: ClipboardReader.Answer<String?>, ms: Double) {
  let from = uptimeMs()
  let answer = await withCheckedContinuation { (first: CheckedContinuation<ClipboardReader.Answer<String?>, Never>) in
    var waiting: CheckedContinuation<ClipboardReader.Answer<String?>, Never>? = first
    let body = { (items: [ClipboardReader.Item]) -> String? in
      if Thread.isMainThread { failClipboard("a read ran on main") }
      return ClipboardReader.text(items)
    }
    let done = { (answer: ClipboardReader.Answer<String?>) in
      if !Thread.isMainThread { failClipboard("a read was answered off main") }
      answers.add()
      waiting?.resume(returning: answer)
      waiting = nil
    }
    if let limit {
      ClipboardReader.read(pasteboard, limit: limit, body: body, done: done)
    } else {
      ClipboardReader.read(pasteboard, body: body, done: done)
    }
  }
  return (answer, uptimeMs() - from)
}

@MainActor private func checkHasText(_ pasteboard: NSPasteboard, _ expected: Bool, _ what: String) {
  let from = uptimeMs()
  let hasText = ClipboardReader.hasText(pasteboard)
  let ms = uptimeMs() - from
  checkClipboard(hasText == expected, "\(what): hasText is \(expected)")
  checkClipboard(ms < 100, "\(what): hasText took \(ms) ms")
}

/// An owner that answers after 3 s: the first read is given up on at the 2 s limit, and the next gets the text.
@MainActor private func checkSlowOwner(_ owner: ClipboardOwner) async {
  let answers = ClipboardAnswers()
  checkHasText(owner.pasteboard, true, "a slow owner")
  let first = await readText(owner.pasteboard, answers)
  checkClipboard(isTimedOut(first.answer), "a slow owner's read timed out: \(first)")
  checkClipboard((1950...2400).contains(first.ms), "it timed out at the 2 s limit: \(first.ms) ms")
  checkHasText(owner.pasteboard, true, "a slow owner still being read")

  let second = await readText(owner.pasteboard, answers)
  checkClipboard(text(second.answer) == "copied text", "the read after it got the text: \(second)")
  let third = await readText(owner.pasteboard, answers)
  checkClipboard(text(third.answer) == "copied text", "a read once the owner answered got the text: \(third)")
  checkClipboard(third.ms < 100, "and at once: \(third.ms) ms")
  checkClipboard(answers.count == 3, "three reads, three answers: \(answers.count)")
}

/// An owner that answers at once, and a pasteboard with no text.
@MainActor private func checkQuickOwner(_ owner: ClipboardOwner) async {
  let answers = ClipboardAnswers()
  checkHasText(owner.pasteboard, true, "a quick owner")
  let read = await readText(owner.pasteboard, answers)
  checkClipboard(text(read.answer) == "copied text", "a quick owner's text was read: \(read)")
  checkClipboard(read.ms < 1000, "without waiting for the limit: \(read.ms) ms")

  let empty = privatePasteboard()
  empty.clearContents()
  checkHasText(empty, false, "an empty pasteboard")
  let none = await readText(empty, answers)
  checkClipboard(!isTimedOut(none.answer) && text(none.answer) == nil, "no text is an answer of its own: \(none)")
  empty.releaseGlobally()
}

/// Answers that come at about the limit: whichever is first, done is called once.
@MainActor private func checkAnswersAtTheLimit() async {
  let answers = ClipboardAnswers()
  let pasteboard = privatePasteboard()
  for step in 0..<20 {
    await withCheckedContinuation { (given: CheckedContinuation<Void, Never>) in
      var waiting: CheckedContinuation<Void, Never>? = given
      // From 5 ms before the limit to 4.5 ms after it.
      let takes = 0.045 + Double(step) * 0.0005
      ClipboardReader.read(
        pasteboard, limit: 0.05, body: { _ in Thread.sleep(forTimeInterval: takes) },
        done: { _ in
          answers.add()
          waiting?.resume()
          waiting = nil
        })
    }
  }
  try? await Task.sleep(nanoseconds: 100_000_000)  // The last read's other answer would be in by now.
  checkClipboard(answers.count == 20, "20 reads at the limit, 20 answers: \(answers.count)")
  pasteboard.releaseGlobally()
}

/// What NSPasteboard itself answers for one copy of each kind, a read answers too. NSPasteboard is asked first: this
/// process owns the copy, and supplies it on main.
@MainActor private func checkSameAsCocoa() async {
  func item(_ type: String, _ data: Data) -> NSPasteboardItem {
    let item = NSPasteboardItem()
    item.setData(data, forType: .init(type))
    return item
  }
  let utf8 = "public.utf8-plain-text"
  let password = item(utf8, Data("secret".utf8))
  password.setData(Data(), forType: .init("org.nspasteboard.ConcealedType"))
  password.setData(Data(), forType: .init("org.nspasteboard.TransientType"))
  let long = String(repeating: "caf\u{e9} \u{1F600}\n", count: 100_000)  // 1.1 MB
  let file = item(utf8, Data("a b.png".utf8))
  file.setData(Data("file:///etc/a%20b.png".utf8), forType: .fileURL)
  let copies: [(what: String, objects: [NSPasteboardWriting], text: String?, files: [String])] = [
    ("text", ["a\u{e9}\u{1F600}\n" as NSString], "a\u{e9}\u{1F600}\n", []),
    ("empty text", ["" as NSString], "", []),
    ("two texts", [item(utf8, Data("one".utf8)), item(utf8, Data("two".utf8))], "one\ntwo", []),
    ("text beside another kind", [item("public.html", Data("b".utf8)), item(utf8, Data("two".utf8))], "two", []),
    ("text not in UTF-8", [item(utf8, Data([0x61, 0xff]))], nil, []),
    ("UTF-16", [item("public.utf16-plain-text", "x\u{e9}".data(using: .utf16)!)], "x\u{e9}", []),
    ("rich text", [item("public.rtf", Data(#"{\rtf1 hi}"#.utf8))], "hi", []),
    (
      "rich text beside text", [item("public.rtf", Data(#"{\rtf1 hi}"#.utf8)), item(utf8, Data("two".utf8))],
      "hi\ntwo", []
    ),
    ("web page source", [item("public.html", Data("<b>hi</b>".utf8))], nil, []),
    ("every line end", ["a\r\nb\rc\nd\n" as NSString], "a\r\nb\rc\nd\n", []),
    ("a password", [password], "secret", []),
    ("a very long text", [long as NSString], long, []),
    ("a file as Finder copies it", [file], "a b.png", ["/etc/a b.png"]),
    ("a web address", [NSURL(string: "https://example.com/a")!], nil, []),
    (
      "two files", [NSURL(fileURLWithPath: "/etc/a b.png"), NSURL(fileURLWithPath: "/etc/hosts")], nil,
      ["/etc/a b.png", "/etc/hosts"]
    ),
  ]
  for copy in copies {
    let pasteboard = privatePasteboard()
    pasteboard.clearContents()
    pasteboard.writeObjects(copy.objects)
    let urls = pasteboard.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL]
    checkClipboard(pasteboard.string(forType: .string) == copy.text, "\(copy.what): NSPasteboard's text")
    checkClipboard((urls ?? []).map(\.path) == copy.files, "\(copy.what): NSPasteboard's files")
    if copy.what != "text not in UTF-8" {  // Only a read can tell.
      checkClipboard(ClipboardReader.hasText(pasteboard) == (copy.text != nil), "\(copy.what): hasText")
    }
    let read = await withCheckedContinuation { given in
      ClipboardReader.read(
        pasteboard, body: { (ClipboardReader.text($0), ClipboardReader.filePaths($0)) },
        done: { given.resume(returning: $0) })
    }
    guard case .value(let (text, files)) = read else { failClipboard("\(copy.what) timed out") }
    checkClipboard(text == copy.text, "\(copy.what): text is \(String(describing: text))")
    checkClipboard(files == copy.files, "\(copy.what): files are \(files)")
    pasteboard.releaseGlobally()
  }
}

/// Main copies and reads as the app does while reads of the same pasteboard run: NSPasteboard used by both crashes.
@MainActor private func checkMainInUse() async {
  let answers = ClipboardAnswers()
  let pasteboard = privatePasteboard()
  for _ in 0..<300 {
    pasteboard.clearContents()
    pasteboard.setString("copied text", forType: .string)
    async let read = readText(pasteboard, answers)
    for _ in 0..<10 {
      _ = ClipboardReader.hasText(pasteboard)
      _ = pasteboard.string(forType: .string)
      await Task.yield()
    }
    let answer = await read.answer
    checkClipboard(text(answer) == "copied text", "a read beside main's got the text: \(answer)")
  }
  pasteboard.releaseGlobally()
}

/// A stuck owner takes no more than its share: a fifth paste of its copy fails at once, and what is copied after it is
/// read at once. Four stuck copies are the most that are waited for, and once they end reads work again.
@MainActor private func checkStuckOwners(_ slow: ClipboardOwner) async {
  let answers = ClipboardAnswers()
  for _ in 0..<4 {
    ClipboardReader.read(slow.pasteboard, body: ClipboardReader.text, done: { _ in answers.add() })
  }
  let fifth = await readText(slow.pasteboard, answers)
  checkClipboard(isTimedOut(fifth.answer), "a fifth read of a stuck copy timed out: \(fifth)")
  checkClipboard(fifth.ms < 100, "and at once: \(fifth.ms) ms")
  slow.pasteboard.clearContents()
  slow.pasteboard.setString("copied after", forType: .string)
  let after = await readText(slow.pasteboard, answers)
  checkClipboard(text(after.answer) == "copied after", "what was copied after it was read: \(after)")
  checkClipboard(after.ms < 1000, "without waiting for the stuck copy: \(after.ms) ms")

  let answered = DispatchSemaphore(value: 0)
  let stuck = (0..<4).map { _ in privatePasteboard() }
  for pasteboard in stuck.dropLast() {
    ClipboardReader.read(pasteboard, body: { _ in answered.wait() }, done: { _ in answers.add() })
  }
  let one = await readText(stuck[3], answers)
  checkClipboard(isTimedOut(one.answer) && one.ms < 100, "a fifth stuck copy is not waited for: \(one)")
  stuck.dropLast().forEach { _ in answered.signal() }
  while answers.count < 10 { try? await Task.sleep(nanoseconds: 10_000_000) }
  let again = await readText(slow.pasteboard, answers)
  checkClipboard(text(again.answer) == "copied after", "a read after them got the text: \(again)")
  try? await Task.sleep(nanoseconds: 2_000_000_000)  // Past every limit: a second answer would be in by now.
  checkClipboard(answers.count == 11, "eleven reads, eleven answers: \(answers.count)")
  stuck.forEach { $0.releaseGlobally() }
}

/// Something else is copied in the middle of a read: the paste is all of the new copy, never a part of the old one.
@MainActor private func checkCopiedMeanwhile() async {
  let pasteboard = privatePasteboard()
  pasteboard.clearContents()
  pasteboard.writeObjects(["one" as NSString, "two" as NSString])
  let read = await withCheckedContinuation { given in
    ClipboardReader.read(
      pasteboard,
      body: { items in
        let first = items.first?.data(.string)
        if first == Data("one".utf8) {
          DispatchQueue.main.sync {
            pasteboard.clearContents()
            pasteboard.writeObjects(["new" as NSString, "copy" as NSString])
          }
        }
        let texts = [first] + items.dropFirst().map { $0.data(.string) }
        return texts.map { $0.map { String(decoding: $0, as: UTF8.self) } }
      },
      done: { given.resume(returning: $0) })
  }
  guard case .value(let texts) = read else { failClipboard("a copy made in the middle of a read timed out") }
  checkClipboard(texts == ["new", "copy"], "a copy made in the middle of a read is read whole: \(texts)")
  pasteboard.releaseGlobally()
}

/// Something else is copied during every read: it starts again only until the time is up, and is answered once.
@MainActor private func checkCopiedWithoutEnd() async {
  let answers = ClipboardAnswers()
  let runs = ClipboardAnswers()
  let pasteboard = privatePasteboard()
  let answer = await withCheckedContinuation { given in
    ClipboardReader.read(
      pasteboard, limit: 0.3,
      body: { _ in
        Thread.sleep(forTimeInterval: 0.02)
        DispatchQueue.main.sync {
          runs.add()
          pasteboard.clearContents()
        }
      },
      done: {
        answers.add()
        if answers.count == 1 { given.resume(returning: $0) }
      })
  }
  guard case .timedOut = answer else { failClipboard("a read of a clipboard that never rests was answered") }
  checkClipboard(runs.count > 1, "it started again: \(runs.count) runs")
  try? await Task.sleep(nanoseconds: 100_000_000)  // The run that was under way ends.
  let ended = runs.count
  try? await Task.sleep(nanoseconds: 200_000_000)
  checkClipboard(runs.count == ended, "it does not start again once given up on: \(runs.count - ended) runs more")
  checkClipboard(answers.count == 1, "one read, one answer: \(answers.count)")
  pasteboard.releaseGlobally()
}

/// The longest time main went without running a 5 ms timer.
@MainActor private final class MainGap {
  private(set) var longestMs = 0.0
  private var last = uptimeMs()
  private let timer = DispatchSource.makeTimerSource(queue: .main)
  init() {
    timer.schedule(deadline: .now(), repeating: .milliseconds(5), leeway: .nanoseconds(0))
    timer.setEventHandler { [unowned self] in MainActor.assumeIsolated { tick() } }
    timer.resume()
  }
  private func tick() {
    let now = uptimeMs()
    longestMs = max(longestMs, now - last)
    last = now
  }
}

if CommandLine.arguments.dropFirst().first == "--owner" {
  ownClipboard(CommandLine.arguments[2], delay: Double(CommandLine.arguments[3])!)
}
private let slowOwner = ClipboardOwner(delay: 3)
private let quickOwner = ClipboardOwner(delay: 0)
private let secondSlowOwner = ClipboardOwner(delay: 3)
Task { @MainActor in
  let gap = MainGap()
  async let slow: Void = checkSlowOwner(slowOwner)
  async let quick: Void = checkQuickOwner(quickOwner)
  async let limit: Void = checkAnswersAtTheLimit()
  async let same: Void = checkSameAsCocoa()
  _ = await (slow, quick, limit, same)
  await checkMainInUse()
  await checkCopiedMeanwhile()
  await checkCopiedWithoutEnd()
  // Last: it takes every place there is.
  await checkStuckOwners(secondSlowOwner)
  checkClipboard(gap.longestMs < 100, "main was never held over 100 ms: \(gap.longestMs) ms")
  clipboardOwners.forEach { $0.end() }
  print("clipboard reader: \(clipboardCheckCount) checks passed (main's longest gap \(Int(gap.longestMs)) ms)")
  exit(0)
}
RunLoop.main.run()
