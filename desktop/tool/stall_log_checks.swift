// Appended to MainThreadStallLog.swift by check_native_window.sh --stall-log, which links it with -export_dynamic so
// dladdr names this file's functions. The main thread runs its run loop; a driver thread holds it, idles it and reads
// the lines back. Everything is written into a temporary folder this check removes; the pasteboard it reads is a
// private named one, never the general pasteboard.
import AppKit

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

/// The bytes one blocking read took: the system call's direct caller, which no frame record names.
@inline(never) func stallCheckReadByte(_ file: Int32) -> Int {
  var byte: UInt8 = 0
  let count = read(file, &byte, 1)
  return count
}

private let coldSize = 16 << 20

/// Makes a file whose bytes are on the disk and not in memory, and gives it mapped, for `touchCold`.
private func coldPages() -> UnsafeMutableRawPointer {
  let size = coldSize
  let path = stallRoot.appendingPathComponent("cold").path
  let file = open(path, O_RDWR | O_CREAT | O_EXCL, 0o600)
  checkStall(file >= 0 && fcntl(file, F_NOCACHE, 1) == 0, "a file past the system's cache opens")
  let bytes = [UInt8](repeating: 7, count: size)
  checkStall(write(file, bytes, size) == size && fsync(file) == 0, "the cold bytes are written")
  let pages = mmap(nil, size, PROT_READ, MAP_PRIVATE, file, 0)!
  checkStall(pages != MAP_FAILED && madvise(pages, size, MADV_RANDOM) == 0, "the cold bytes are mapped")
  close(file)
  unlink(path)
  return pages
}

/// Brings [pages] back from the disk, 1024 of 16 KB or 4096 of 4 KB, and lets them go.
private func touchCold(_ pages: UnsafeMutableRawPointer) {
  var sum = 0
  for offset in stride(from: 0, to: coldSize, by: 4096) {
    sum += Int(pages.load(fromByteOffset: offset, as: UInt8.self))
  }
  checkStall(sum == 7 * coldSize / 4096, "the cold bytes were read")
  munmap(pages, coldSize)
}

/// What the next lookup of a frame brings back, as when the memory the images' symbols lay in was given away.
private var coldSymbols: UnsafeMutableRawPointer?

/// The log's own lookups come here, this file being built with it.
func dladdr(_ address: UnsafeRawPointer!, _ info: UnsafeMutablePointer<Dl_info>!) -> Int32 {
  if let pages = coldSymbols {
    coldSymbols = nil
    touchCold(pages)
  }
  return Darwin.dladdr(address, info)
}

/// What the next line written brings back, as `coldSymbols`.
private var coldLine: UnsafeMutableRawPointer?

/// The log's own stamps come here, as its lookups do above.
@discardableResult
func localtime_r(_ clock: UnsafePointer<time_t>!, _ local: UnsafeMutablePointer<tm>!) -> UnsafeMutablePointer<tm>! {
  if let pages = coldLine {
    coldLine = nil
    touchCold(pages)
  }
  return Darwin.localtime_r(clock, local)
}

/// Swift marks the frame record of an async function.
@MainActor @inline(never) func stallCheckHoldAsync(_ ms: UInt64) async { stallCheckHoldMain(ms) }

/// Waits for a lock under eight timers that fire one another: over twelve of the system's frames below this handler.
private func waitUnderDeepSystemFrames(_ lock: NSLock) {
  var timer = Timer(timeInterval: 1, target: lock, selector: #selector(NSLocking.lock), userInfo: nil, repeats: false)
  for _ in 0..<8 {
    timer = Timer(timeInterval: 1, target: timer, selector: #selector(Timer.fire), userInfo: nil, repeats: false)
  }
  timer.fire()
  lock.unlock()
}

/// The log's own watcher thread, found by its name.
private func watcherThread() -> thread_act_t {
  var threads: thread_act_array_t?
  var count: mach_msg_type_number_t = 0
  task_threads(mach_task_self_, &threads, &count)
  for index in 0..<Int(count) {
    var name = [CChar](repeating: 0, count: 64)
    guard let thread = pthread_from_mach_thread_np(threads![index]) else { continue }
    pthread_getname_np(thread, &name, name.count)
    if String(cString: name) == "harness.stall-log" { return threads![index] }
  }
  failStall("no watcher thread")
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
  guard let range = line.range(of: #"main thread held (\d+) ms · "#, options: .regularExpression) else {
    return nil
  }
  return Int(line[range].dropFirst("main thread held ".count).prefix { $0.isNumber })
}

/// What a final line says main computed, in milliseconds, and the pages brought back, or nil without them.
private func usage(_ line: String) -> (cpuMs: Int, pages: Int)? {
  guard let range = line.range(of: #" ms · cpu=\d+ ms · pages=\d+ · place="#, options: .regularExpression) else {
    return nil
  }
  let numbers = line[range].split { !$0.isNumber }.compactMap { Int($0) }
  return (numbers[0], numbers[1])
}

private func isInterim(_ line: String) -> Bool { line.contains("main thread held over 2000 ms so far · place=") }

private func matches(_ line: String, _ pattern: String) -> Bool {
  line.range(of: pattern, options: .regularExpression) != nil
}

private let stamp = #"^\[\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\] WARN  stall   "#
// An Objective-C symbol has spaces (`-[NSPasteboard _dataForType:index:]`), so frames are split on " < " first.
private let frame = #"^([^ `]+(`[^`]+)?\+0x[0-9a-f]+|\?)$"#
private let places = "(clipboard|process_start|file_io|file_sync|socket_wait|webview|text_layout|raster_wait"
  + "|swift_handler|dart|other)"
private let placeLine = stamp
  + #"main thread held (over 2000 ms so far|\d+ ms( · cpu=\d+ ms · pages=\d+)?) · place="# + places
  + #" · chip=(intel|apple) · at "#

/// Whether [line] is a stall line: its stamp, level, category, length, place, chip, and one to twelve frames.
private func isPlaceLine(_ line: String) -> Bool {
  guard let head = line.range(of: placeLine, options: .regularExpression) else { return false }
  let frames = line[head.upperBound...].components(separatedBy: " < ")
  return frames.count <= 12 && frames.allSatisfy { matches($0, frame) }
}
private let summaryLine = stamp + #"\d+ stalls? over \d+ ms not written · \d+ lines an hour at most$"#

/// The `place=` and `chip=` a line names.
private func field(_ name: String, _ line: String) -> String? {
  guard let range = line.range(of: " \(name)=[a-z_]+ ", options: .regularExpression) else { return nil }
  return String(line[range].dropFirst(name.count + 2).dropLast())
}

/// The chip as the check reads it itself: Apple silicon also under Rosetta.
private let expectedChip: String = {
  var arm64: Int32 = 0
  var size = MemoryLayout<Int32>.size
  return sysctlbyname("hw.optional.arm64", &arm64, &size, nil, 0) == 0 && arm64 == 1 ? "apple" : "intel"
}()

/// The stalls a log handed to its onStall, and whether each came on main.
private final class StallCalls {
  private let lock = NSLock()
  private var calls: [(ms: Int, place: String, onMain: Bool)] = []
  func record(_ ms: Int, _ place: String) {
    lock.lock()
    calls.append((ms, place, Thread.isMainThread))
    lock.unlock()
  }
  var all: [(ms: Int, place: String, onMain: Bool)] { lock.lock(); defer { lock.unlock() }; return calls }
}
private let mainCalls = StallCalls()
private let cappedCalls = StallCalls()

/// Answers its board's one type lazily, after holding the thread that asked for 600 ms. No Swift name in here says
/// pasteboard, so only AppKit's own frames can.
private final class SlowOwner: NSObject {
  @objc(pasteboard:provideDataForType:) func answer(_ board: AnyObject, type: NSString) {
    stallCheckHoldMain(600)
  }
}

/// A made-up frame: of the system's [image], or of the app, its Dart or Flutter.
private func madeUp(
  _ symbol: String?, _ owner: MainThreadStallLog.Frame.Owner = .system, image: String = "libsystem_kernel.dylib"
) -> MainThreadStallLog.Frame {
  .init(image: image, symbol: symbol, offset: 8, owner: owner)
}

/// The place rules over made-up stacks, innermost frame first: the places a check cannot hold main in, and the ones
/// told apart by what lies nearest. Every wrong one is named at once.
private func checkPlaceRules() {
  let flutter = madeUp("FlutterDartProject", .flutter, image: "FlutterMacOS")
  let dart = madeUp("kDartSnapshotText", .dart, image: "App")
  let handler = madeUp("$s7Harness17MainFlutterWindowC", .app, image: "Harness")
  let appKit = madeUp("-[NSApplication run]", image: "AppKit")
  let entry = [
    appKit, madeUp("NSApplicationMain", image: "AppKit"), madeUp("main", .app, image: "Harness"),
    madeUp("start", image: "dyld"),
  ]
  let condition = [madeUp("__psynch_cvwait"), madeUp("_pthread_cond_wait", image: "libsystem_pthread.dylib")]
  let runLoop = [
    madeUp("mach_msg2_trap"), madeUp("__CFRunLoopRun", image: "CoreFoundation"),
    madeUp("_CFRunLoopRunSpecificWithOptions", image: "CoreFoundation"),
  ]
  let stacks: [(place: String, what: String, frames: [MainThreadStallLog.Frame])] = [
    ("clipboard", "a clipboard read from Dart", [
      madeUp("mach_msg2_trap"), madeUp("_CFPasteboardCopyData", image: "CoreFoundation"), flutter, dart,
    ]),
    ("webview", "a web view opening", [madeUp("mach_msg2_trap"), madeUp(nil, image: "WebKit"), handler]),
    ("text_layout", "text laid out by the system", [
      madeUp("memmove"), madeUp("CTLineCreateWithAttributedString", image: "CoreText"), handler,
    ]),
    ("process_start", "a program started", [madeUp("__posix_spawn"), madeUp("posix_spawn"), handler]),
    ("process_start", "a fork from Dart", [madeUp("__fork"), madeUp("fork"), flutter, dart]),
    ("file_sync", "an fsync from Dart", [madeUp("fsync"), dart]),
    ("file_sync", "a full sync", [madeUp("__fcntl_nocancel"), flutter, dart]),
    ("file_io", "a read from Dart", [madeUp("__read_nocancel"), flutter, dart]),
    ("file_io", "a stat", [madeUp("stat64"), handler]),
    ("socket_wait", "a socket's select", [madeUp("__select$DARWIN_EXTSN"), handler]),
    ("socket_wait", "a socket's recvfrom", [madeUp("__recvfrom"), handler]),
    ("raster_wait", "Flutter waits for its raster thread", condition + [flutter, appKit]),
    ("raster_wait", "the same, in a handler that resized the window", condition + [flutter, appKit, handler]),
    ("raster_wait", "a resize waits for its frame in Flutter's own run loop", runLoop + [flutter, flutter, appKit]),
    ("dart", "Dart works while a resize waits for its frame", [dart, flutter] + runLoop + [flutter, appKit]),
    ("dart", "a garbage collection waits for its helpers", condition + [flutter, flutter, dart, flutter]),
    ("swift_handler", "a handler Flutter called waits for a queue", [
      madeUp("kevent_id"), madeUp("_dispatch_sync_f_slow", image: "libdispatch.dylib"), handler, flutter,
    ]),
    ("swift_handler", "a handler Dart called", [madeUp("memmove"), handler, flutter, dart, flutter]),
    ("dart", "Dart a handler called", [dart, flutter, handler, appKit]),
    ("swift_handler", "a handler whose name says pasteboard", [
      madeUp("$sSo16NSPasteboardTypeaSHSCWl", .app, image: "Harness"), flutter,
    ]),
    ("other", "AppKit at work", [madeUp("memmove")]),
    ("other", "nothing sampled", []),
  ]
  var wrong: [String] = []
  for stack in stacks {
    let place = MainThreadStallLog.place(of: stack.frames + (stack.frames.isEmpty ? [] : entry))
    if place != stack.place { wrong.append("\(stack.what): \(place), not \(stack.place)") }
  }
  checkStall(wrong.isEmpty, "the place rules:\n  " + wrong.joined(separator: "\n  "))
  stallCheckCount += stacks.count - 1
}

/// A blocking C call as main's whole task: nothing of the app is on the stack but its `main`.
private func mainCallsUsleep(_ microseconds: Int) {
  typealias Post = @convention(c) (DispatchQueue, UnsafeRawPointer?, UnsafeRawPointer) -> Void
  let process = UnsafeMutableRawPointer(bitPattern: -2)  // RTLD_DEFAULT
  let post = unsafeBitCast(dlsym(process, "dispatch_async_f"), to: Post.self)
  post(.main, UnsafeRawPointer(bitPattern: microseconds), dlsym(process, "usleep"))
}

/// Waits for the [count]th line of the main log and the [count]th stall handed on, checks they agree, and gives the
/// line.
@discardableResult
private func expectStall(_ count: Int, _ what: String, place: String, ms: ClosedRange<Int>) -> String {
  waitForStall("\(what)'s line: \(stallLines(mainDirectory))", seconds: 3) {
    stallLines(mainDirectory).filter { heldMs($0) != nil }.count == count
  }
  let line = stallLines(mainDirectory).filter { heldMs($0) != nil }[count - 1]
  checkStall(ms.contains(heldMs(line)!), "\(what): the line says \(ms) ms: \(line)")
  checkStall(field("place", line) == place, "\(what): place=\(place): \(line)")
  checkStall(field("chip", line) == expectedChip, "\(what): chip=\(expectedChip): \(line)")
  waitForStall("\(what)'s stall handed on: \(mainCalls.all)", seconds: 2) { mainCalls.all.count >= count }
  let calls = mainCalls.all
  checkStall(calls.count == count, "\(what): one stall handed on once: \(calls)")
  let call = calls[count - 1]
  checkStall(
    call.ms == heldMs(line) && call.place == place && call.onMain,
    "\(what): handed on, on main, as the line says: \(call) \(line)")
  return line
}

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
  checkPlaceRules()
  DispatchQueue.main.sync {}

  // a) Held 700 ms in a named function: one line, its length, and the place names the function.
  DispatchQueue.main.sync { stallCheckHoldMain(700) }
  waitForStall("the 700 ms stall's line", seconds: 2) { !stallLines(mainDirectory).isEmpty }
  let first = stallLines(mainDirectory)
  checkStall(first.count == 1, "one stall wrote one line: \(first)")
  checkStall(first[0].contains("stallCheckHoldMain"), "the place names the holding function: \(first[0])")
  // In the check, the app's own image is the check itself.
  let computed = expectStall(1, "the 700 ms stall", place: "swift_handler", ms: 650...1000)
  // From the sample on, so without the threshold's 250 ms; and a busy computer gives main a part of the 450 left.
  checkStall(
    usage(computed).map { (100...heldMs(computed)! - 200).contains($0.cpuMs) } == true,
    "a hold that computes says so, from its sample on: \(computed)")
  checkStall(isPlaceLine(first[0]), "the line is in the app log's format: \(first[0])")
  let names = (try? FileManager.default.contentsOfDirectory(atPath: mainDirectory.path)) ?? []
  checkStall(names == [todayLogName()], "the line is in today's app log: \(names)")

  // b) Idle, then busy in short tasks: no line, and no watcher wake while idle.
  DispatchQueue.main.sync {}
  usleep(600_000)  // The watcher parks at its next look at a waiting main.
  let wakesBefore = MainThreadStallLog.shared!.watcherWakes
  usleep(1_000_000)
  let idleWakes = MainThreadStallLog.shared!.watcherWakes - wakesBefore
  checkStall(idleWakes == 0, "the watcher never woke while main was idle: \(idleWakes) wakes")
  for _ in 0..<50 { DispatchQueue.main.sync { stallCheckHoldMain(20) } }
  usleep(400_000)  // Past the threshold and a poll: a line from the short tasks would be in by now.
  checkStall(stallLines(mainDirectory).count == 1, "short tasks wrote nothing: \(stallLines(mainDirectory))")

  // A frame's work every 16 ms, as while the app animates: a few wakes a second, not one a frame.
  let framesFrom = (wakes: MainThreadStallLog.shared!.watcherWakes, ms: uptimeMs())
  for _ in 0..<60 {
    DispatchQueue.main.sync { stallCheckHoldMain(2) }
    usleep(14_000)
  }
  let frameWakes = MainThreadStallLog.shared!.watcherWakes - framesFrom.wakes
  let framesMs = Int(uptimeMs() - framesFrom.ms)
  checkStall(frameWakes <= framesMs / 250 + 2, "the watcher woke \(frameWakes) times in \(framesMs) ms of frames")

  // Main in AppKit's loop for a menu or a window's resize, and in a modal panel's: waiting there is not held.
  // NSApplication makes both modes common ones in the app; there is none here.
  for mode in ["NSEventTrackingRunLoopMode", "NSModalPanelRunLoopMode"] {
    DispatchQueue.main.sync {
      CFRunLoopAddCommonMode(CFRunLoopGetMain(), CFRunLoopMode(mode as CFString))
      let timer = Timer(timeInterval: 0.05, repeats: true) { _ in }
      RunLoop.current.add(timer, forMode: RunLoop.Mode(mode))
      CFRunLoopRunInMode(CFRunLoopMode(mode as CFString), 0.6, false)
      timer.invalidate()
    }
  }
  usleep(400_000)
  checkStall(stallLines(mainDirectory).count == 1, "nested run loops wrote nothing: \(stallLines(mainDirectory))")

  // c) Held 3 s: the interim line is in while main is still held, then the final line.
  let done = StallFlag()
  coldSymbols = coldPages()
  coldLine = coldPages()
  DispatchQueue.main.async {
    stallCheckHoldMain(3000)
    done.raise()
  }
  waitForStall("the interim line", seconds: 3) { stallLines(mainDirectory).contains(where: isInterim) }
  checkStall(!done.isRaised, "the interim line was written while main was still held")
  waitForStall("the 3 s stall's final line", seconds: 2) { stallLines(mainDirectory).count == 3 }
  let long = stallLines(mainDirectory)
  checkStall(isInterim(long[1]), "the interim line comes before the final one: \(long)")
  checkStall(long[1].contains("stallCheckHoldMain"), "the interim line names the holding function: \(long[1])")
  checkStall(field("place", long[1]) == "swift_handler", "the interim line has the place: \(long[1])")
  // Handed on once, at the end: never for the interim line.
  let longLine = expectStall(2, "the 3 s stall", place: "swift_handler", ms: 2900...3600)
  checkStall(coldSymbols == nil && coldLine == nil, "the interim line's lookup and its writing brought pages back")
  checkStall(usage(longLine).map { $0.pages < 500 } == true, "the interim line's pages are not the hold's: \(longLine)")

  // A blocking read on a pipe nobody writes for 600 ms: file_io.
  var pipeEnds: [Int32] = [0, 0]
  checkStall(pipe(&pipeEnds) == 0, "a pipe opens")
  DispatchQueue.global().asyncAfter(deadline: .now() + 0.6) { _ = write(pipeEnds[1], "x", 1) }
  // Sampled in the middle, neither it nor the sleep below is cut short.
  let bytes = DispatchQueue.main.sync { stallCheckReadByte(pipeEnds[0]) }
  checkStall(bytes == 1, "the held read still got its byte: \(bytes)")
  close(pipeEnds[0])
  close(pipeEnds[1])
  let readLine = expectStall(3, "the pipe read", place: "file_io", ms: 550...1000)
  checkStall(readLine.contains("stallCheckReadByte"), "the line names the read's direct caller: \(readLine)")

  // A sleep in the check's own code: swift_handler.
  coldSymbols = coldPages()
  let slept = DispatchQueue.main.sync { usleep(600_000) }
  checkStall(slept == 0, "the held sleep was not interrupted: \(slept)")
  let sleep = expectStall(4, "the sleep", place: "swift_handler", ms: 550...1000)
  // The pages the watcher brings back to name the place are its own, not the hold's.
  checkStall(coldSymbols == nil, "the line's lookup brought pages back")
  checkStall(usage(sleep).map { $0.cpuMs < 100 && $0.pages < 500 } == true, "a hold that waits does neither: \(sleep)")

  // A private pasteboard whose owner answers after 600 ms: clipboard.
  let board = NSPasteboard(name: NSPasteboard.Name("ai.autonomous.harness.stall-check.\(UUID().uuidString)"))
  let slowType = NSPasteboard.PasteboardType("ai.autonomous.harness.stall-check")
  let owner = SlowOwner()
  DispatchQueue.main.sync {
    board.declareTypes([slowType], owner: owner)
    _ = board.data(forType: slowType)
  }
  board.releaseGlobally()
  expectStall(5, "the pasteboard read", place: "clipboard", ms: 550...1000)

  // A system call with nothing of the app above its `main`: other.
  mainCallsUsleep(600_000)
  expectStall(6, "a bare system call", place: "other", ms: 550...1000)

  // Held in an async function: the frames outward of it are there too.
  Task { @MainActor in await stallCheckHoldAsync(600) }
  let asyncLine = expectStall(7, "the async hold", place: "swift_handler", ms: 550...1000)
  checkStall(asyncLine.contains("_dispatch_main_queue_"), "the line goes on past an async frame: \(asyncLine)")

  // Held deep in the system: the handler is judged by though the line's twelve frames end before it.
  let deepLock = NSLock()
  deepLock.lock()
  DispatchQueue.main.async { waitUnderDeepSystemFrames(deepLock) }
  usleep(600_000)
  deepLock.unlock()
  let deepLine = expectStall(8, "the deep wait", place: "swift_handler", ms: 550...1000)
  checkStall(!deepLine.contains("waitUnderDeep"), "the handler lies past the line's frames: \(deepLine)")

  // Held while pages come back from the disk, after the sample.
  let cold = coldPages()
  DispatchQueue.main.sync {
    usleep(400_000)
    touchCold(cold)
  }
  let paged = expectStall(9, "the cold pages", place: "swift_handler", ms: 400...3000)
  checkStall(usage(paged).map { $0.pages >= 500 } == true, "a hold that brings pages back says how many: \(paged)")

  // The watcher held too, as when the computer pages: both stalls are still told, by main's own measure of each.
  let watcher = watcherThread()
  DispatchQueue.main.sync {
    thread_suspend(watcher)
    stallCheckHoldMain(600)
  }
  usleep(50_000)  // Main waits in between, so they are two.
  DispatchQueue.main.sync { stallCheckHoldMain(400) }
  usleep(50_000)
  thread_resume(watcher)
  waitForStall("the stalls the watcher slept through: \(mainCalls.all)", seconds: 3) { mainCalls.all.count >= 11 }
  let unsampled = stallLines(mainDirectory).filter { heldMs($0) != nil }.dropFirst(9)
  let unsampledCalls = mainCalls.all.dropFirst(9)
  checkStall(
    unsampled.count == 2 && unsampled.allSatisfy { field("place", $0) == "other" && usage($0) == nil }
      && (550...1000).contains(heldMs(unsampled.first!)!) && (350...800).contains(heldMs(unsampled.last!)!),
    "each stall the watcher slept through has its line: \(unsampled)")
  checkStall(
    unsampledCalls.map(\.ms) == unsampled.map { heldMs($0)! }
      && unsampledCalls.allSatisfy { $0.onMain && $0.place == "other" },
    "each stall the watcher slept through is handed on once: \(unsampledCalls)")

  // d) A cap of 3 lines a window: five stalls write three; after the window, the next line says two were not written.
  var capped: MainThreadStallLog!
  DispatchQueue.main.sync {
    capped = MainThreadStallLog(
      directory: cappedDirectory.path, thresholdMs: 100, cap: 3, windowMs: 1500,
      onStall: cappedCalls.record)
    capped.start()
  }
  for count in 1...5 {
    DispatchQueue.main.sync { stallCheckHoldMain(180) }
    if count <= 3 {
      waitForStall("capped line \(count): \(stallLines(cappedDirectory))", seconds: 2) {
        stallLines(cappedDirectory).count == count
      }
    }
  }
  usleep(300_000)  // Past the threshold and a poll: a fourth or fifth line would be in by now.
  checkStall(
    stallLines(cappedDirectory).count == 3, "five stalls under a cap of 3 wrote 3: \(stallLines(cappedDirectory))")
  usleep(1_600_000)  // The window passes.
  DispatchQueue.main.sync { stallCheckHoldMain(180) }
  waitForStall("the line after the window", seconds: 2) { stallLines(cappedDirectory).count == 5 }
  let afterWindow = stallLines(cappedDirectory)
  let summaries = afterWindow.filter { $0.contains("not written") }
  checkStall(
    summaries.count == 1
      && summaries[0].hasSuffix("] WARN  stall   2 stalls over 100 ms not written · 3 lines an hour at most"),
    "one line says 2 stalls were not written: \(afterWindow)")
  checkStall(heldMs(afterWindow[4]) != nil, "the stall after the window has its own line: \(afterWindow)")
  // Every stall is handed on, those past the cap too.
  waitForStall("six capped stalls handed on: \(cappedCalls.all)", seconds: 2) { cappedCalls.all.count >= 6 }
  checkStall(
    cappedCalls.all.count == 6 && cappedCalls.all.allSatisfy { $0.onMain && $0.place == "swift_handler" },
    "six stalls, on main, past the cap too: \(cappedCalls.all)")
  _ = capped

  // e) A line holds only the stamp, level, category, length and frames.
  for line in stallLines(mainDirectory) + stallLines(cappedDirectory) {
    checkStall(isPlaceLine(line) || matches(line, summaryLine), "a line holds only what it may: \(line)")
  }
  // A second start is a no-op: nothing went to the second directory, and its onStall was never called.
  checkStall(stallLines(secondDirectory).isEmpty, "a second start writes nowhere: \(stallLines(secondDirectory))")

  try? FileManager.default.removeItem(at: stallRoot)
  print("stall log: \(stallCheckCount) checks passed")
  exit(0)
}

MainThreadStallLog.start(directory: mainDirectory.path, onStall: mainCalls.record)
MainThreadStallLog.start(directory: secondDirectory.path, onStall: cappedCalls.record)
Thread { runStallChecks() }.start()
CFRunLoopRun()
