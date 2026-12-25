// Appended to MainThreadStallLog.swift by check_native_window.sh --stall-log, which links it with -export_dynamic so
// dladdr names this file's functions. The main thread runs its run loop; a driver thread holds it, idles it and reads
// the lines back. Everything is written into a temporary folder this check removes.
private let stallRoot = FileManager.default.temporaryDirectory
  .appendingPathComponent("stall-checks-\(UUID().uuidString)")
private var stallCheckCount = 0

private func failStall(_ message: String) -> Never {
  FileHandle.standardError.write(Data("stall log: \(message)\n".utf8))
  try? FileManager.default.removeItem(at: stallRoot)
  exit(1)
}

private func checkStall(_ condition: @autoclosure () -> Bool, _ message: @autoclosure () -> String) {
  guard condition() else { failStall(message()) }
  stallCheckCount += 1
}

private func uptimeMs() -> UInt64 { clock_gettime_nsec_np(CLOCK_UPTIME_RAW) / 1_000_000 }

/// Holds the thread it runs on, busy, so the stack sampled at the crossing is in here. Internal, not private: only
/// a global symbol is exported, and dladdr names what is exported.
@inline(never) func stallCheckHoldMain(_ ms: UInt64) {
  let end = uptimeMs() + ms
  while uptimeMs() < end {}
}

/// Every line of every file in [directory], in file-name order.
private func stallLines(_ directory: URL) -> [String] {
  let names = ((try? FileManager.default.contentsOfDirectory(atPath: directory.path)) ?? []).sorted()
  return names.flatMap { name -> [String] in
    let text = (try? String(contentsOf: directory.appendingPathComponent(name), encoding: .utf8)) ?? ""
    return text.split(separator: "\n").map(String.init)
  }
}

/// Polls [condition] every 10 ms until it holds, or fails after [seconds].
private func waitForStall(_ what: @autoclosure () -> String, seconds: Double, _ condition: () -> Bool) {
  let deadline = Date().addingTimeInterval(seconds)
  while !condition() {
    if Date() > deadline { failStall("timed out waiting for \(what())") }
    usleep(10_000)
  }
}

/// The milliseconds a final line says main was held, or nil for any other line.
private func heldMs(_ line: String) -> Int? {
  guard let range = line.range(of: #"main thread held (\d+) ms · at "#, options: .regularExpression) else {
    return nil
  }
  return Int(line[range].dropFirst("main thread held ".count).prefix { $0.isNumber })
}

private func isInterim(_ line: String) -> Bool { line.contains("main thread held over 2000 ms so far · at ") }

private func matches(_ line: String, _ pattern: String) -> Bool {
  line.range(of: pattern, options: .regularExpression) != nil
}

private let stamp = #"^\[\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\] WARN  stall   "#
private let frame = #"[^ `]+(`[^ ]+)?\+0x[0-9a-f]+"#
private let placeLine = stamp + #"main thread held (over 2000 ms so far|\d+ ms) · at "# + frame
  + #"( < "# + frame + #"){0,11}$"#
private let summaryLine = stamp + #"\d+ stalls? over \d+ ms not written in the last hour$"#

/// A flag main sets and the driver reads.
private final class StallFlag {
  private let lock = NSLock()
  private var raised = false
  func raise() { lock.lock(); raised = true; lock.unlock() }
  var isRaised: Bool { lock.lock(); defer { lock.unlock() }; return raised }
}

private func todayLogName() -> String {
  let format = DateFormatter()
  format.dateFormat = "yyyyMMdd"
  return "app-\(format.string(from: Date())).log"
}

private let mainDirectory = stallRoot.appendingPathComponent("main")
private let secondDirectory = stallRoot.appendingPathComponent("second")
private let cappedDirectory = stallRoot.appendingPathComponent("capped")
for directory in [mainDirectory, secondDirectory, cappedDirectory] {
  try! FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
}

private func runStallChecks() {
  DispatchQueue.main.sync {}

  // a) Held 700 ms in a named function: one line, its length, and the place names the function.
  DispatchQueue.main.sync { stallCheckHoldMain(700) }
  waitForStall("the 700 ms stall's line", seconds: 2) { !stallLines(mainDirectory).isEmpty }
  let first = stallLines(mainDirectory)
  checkStall(first.count == 1, "one stall wrote one line: \(first)")
  let held = heldMs(first[0]) ?? -1
  checkStall((650...1000).contains(held), "the line says 650-1000 ms: \(first[0])")
  checkStall(first[0].contains("stallCheckHoldMain"), "the place names the holding function: \(first[0])")
  checkStall(matches(first[0], placeLine), "the line is in the app log's format: \(first[0])")
  let names = (try? FileManager.default.contentsOfDirectory(atPath: mainDirectory.path)) ?? []
  checkStall(names == [todayLogName()], "the line is in today's app log: \(names)")

  // b) Idle, then busy in short tasks: no line, and no watcher wake while idle.
  DispatchQueue.main.sync {}
  usleep(300_000)  // The watcher parks once main has waited a whole poll.
  let wakesBefore = MainThreadStallLog.shared!.watcherWakes
  usleep(1_000_000)
  let idleWakes = MainThreadStallLog.shared!.watcherWakes - wakesBefore
  checkStall(idleWakes == 0, "the watcher never woke while main was idle: \(idleWakes) wakes")
  for _ in 0..<50 { DispatchQueue.main.sync { stallCheckHoldMain(20) } }
  usleep(400_000)  // Past the threshold and a poll: a line from the short tasks would be in by now.
  checkStall(stallLines(mainDirectory).count == 1, "short tasks wrote nothing: \(stallLines(mainDirectory))")

  // c) Held 2.4 s: the interim line is in while main is still held, then the final line.
  let done = StallFlag()
  DispatchQueue.main.async {
    stallCheckHoldMain(2400)
    done.raise()
  }
  waitForStall("the interim line", seconds: 3) { stallLines(mainDirectory).contains(where: isInterim) }
  checkStall(!done.isRaised, "the interim line was written while main was still held")
  waitForStall("the 2.4 s stall's final line", seconds: 2) { stallLines(mainDirectory).count == 3 }
  let long = stallLines(mainDirectory)
  checkStall(isInterim(long[1]), "the interim line comes before the final one: \(long)")
  let longHeld = heldMs(long[2]) ?? -1
  checkStall((2300...3000).contains(longHeld), "the final line says 2300-3000 ms: \(long[2])")
  checkStall(long[1].contains("stallCheckHoldMain"), "the interim line names the holding function: \(long[1])")

  // d) A cap of 3 lines a window: five stalls write three; after the window, the next line says two were not written.
  var capped: MainThreadStallLog!
  DispatchQueue.main.sync {
    capped = MainThreadStallLog(
      directory: cappedDirectory.path, thresholdMs: 100, pollMs: 50, cap: 3, windowMs: 1500)
    capped.start()
  }
  for count in 1...5 {
    DispatchQueue.main.sync { stallCheckHoldMain(180) }
    if count <= 3 {
      waitForStall("capped line \(count): \(stallLines(cappedDirectory))", seconds: 2) { stallLines(cappedDirectory).count == count }
    }
  }
  usleep(300_000)  // Past the threshold and a poll: a fourth or fifth line would be in by now.
  checkStall(stallLines(cappedDirectory).count == 3, "five stalls under a cap of 3 wrote 3: \(stallLines(cappedDirectory))")
  usleep(1_600_000)  // The window passes.
  DispatchQueue.main.sync { stallCheckHoldMain(180) }
  waitForStall("the line after the window", seconds: 2) { stallLines(cappedDirectory).count == 5 }
  let afterWindow = stallLines(cappedDirectory)
  let summaries = afterWindow.filter { $0.contains("not written") }
  checkStall(
    summaries.count == 1 && summaries[0].hasSuffix("] WARN  stall   2 stalls over 100 ms not written in the last hour"),
    "one line says 2 stalls were not written: \(afterWindow)")
  checkStall(heldMs(afterWindow[4]) != nil, "the stall after the window has its own line: \(afterWindow)")
  _ = capped

  // e) A line holds only the stamp, level, category, length and frames.
  for line in stallLines(mainDirectory) + stallLines(cappedDirectory) {
    checkStall(matches(line, placeLine) || matches(line, summaryLine), "a line holds only what it may: \(line)")
  }
  // A second start is a no-op: nothing went to the second directory.
  checkStall(stallLines(secondDirectory).isEmpty, "a second start writes nowhere: \(stallLines(secondDirectory))")

  try? FileManager.default.removeItem(at: stallRoot)
  print("stall log: \(stallCheckCount) checks passed")
  exit(0)
}

MainThreadStallLog.start(directory: mainDirectory.path)
MainThreadStallLog.start(directory: secondDirectory.path)
Thread { runStallChecks() }.start()
CFRunLoopRun()
