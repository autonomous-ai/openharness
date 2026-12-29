import Darwin
import Foundation

/// Writes a line to the app's own log when the main thread is held for over 250 ms: how long, how much of it main
/// computed and how many pages the app brought back, the kind of place it was held in, the chip, and the place as code
/// locations only, never content (#6256). The app's Dart runs on this thread, so a held main thread is a window that
/// stands still; the line is written from a thread of its own, so it is written while main is still held.
///
/// Main only stamps a beat at each run-loop activity. A watcher thread reads the beats: parked while main waits (an
/// idle app wakes it never), else asleep until the next moment a stall could cross the threshold. There it samples
/// main's stack once. Each stall that ends is also handed to `onStall` on main, for the count, past the line cap too.
///
/// Foundation and Darwin only, so `check_native_window.sh --stall-log` builds it alone.
final class MainThreadStallLog {
  /// The app's one log, from `start(directory:)`.
  private(set) static var shared: MainThreadStallLog?

  /// Starts the app's log into [directory], the app log's own folder, handing each stall to [onStall]. Called on
  /// main, once: a second call does nothing.
  static func start(directory: String, onStall: @escaping (_ ms: Int, _ place: String) -> Void) {
    guard shared == nil else { return }
    let log = MainThreadStallLog(directory: directory, onStall: onStall)
    shared = log
    log.start()
  }

  private let directory: String
  private let thresholdNs: UInt64
  private let cap: Int
  private let windowNs: UInt64
  /// Called on main once each stall ends, every stall, never for the interim line: its length and place.
  private let onStall: (Int, String) -> Void
  /// `apple` on Apple silicon, under Rosetta too, else `intel`.
  private let chip: String
  /// This code's own image: the app's executable (or its debug dylib), whose frames are a Swift handler's.
  private let ownImage = UInt(bitPattern: #dsohandle)
  /// A stall still held at this length writes a line before it ends, so a forced quit still leaves one.
  private let interimNs: UInt64 = 2_000_000_000
  /// How often a held main is looked at for its end, and how long main waits before the watcher parks.
  private let lookNs: UInt64 = 100_000_000
  /// Ended stalls kept for a watcher that cannot run, over a minute of them; those past it are not told.
  private let maxEnded = 256
  /// Frames sampled, for the place; and of those, the innermost a line prints.
  private let maxFrames = 32
  private let printedFrames = 12

  private let mainThread: thread_act_t
  private let lock: UnsafeMutablePointer<os_unfair_lock>
  private let wake = DispatchSemaphore(value: 0)

  // Guarded by `lock`: written by main's observers, read by the watcher.
  private var lastBeat: UInt64
  private var waiting = false
  private var parked = false
  /// The gaps between two beats over the threshold while main was not waiting, until the watcher tells them: the held
  /// times, measured on main, and the usage at their end. Main takes that itself: the watcher comes up to a look
  /// later, or far later when the computer pages, and would count what main did next.
  private var ended: [(from: UInt64, ns: UInt64, usage: Usage)] = []
  private var wakes = 0

  // Preallocated, so nothing is allocated while main is suspended (it may be suspended holding malloc's lock).
  private let frames: UnsafeMutablePointer<UInt>
  private let record: UnsafeMutablePointer<UInt>
  #if arch(arm64)
    private let state = UnsafeMutablePointer<arm_thread_state64_t>.allocate(capacity: 1)
    private let stateFlavor = ARM_THREAD_STATE64
  #elseif arch(x86_64)
    private let state = UnsafeMutablePointer<x86_thread_state64_t>.allocate(capacity: 1)
    private let stateFlavor = x86_THREAD_STATE64
  #endif
  private let stateWords: UnsafeMutablePointer<natural_t>
  private let stateCount: mach_msg_type_number_t

  // The watcher's own: when each of the window's lines was written, and the stalls not written since the last line.
  private var written: [UInt64] = []
  private var notWritten = 0

  /// The constants are injected only by the check. Call on main: it is the thread watched.
  init(
    directory: String, thresholdMs: UInt64 = 250, cap: Int = 30, windowMs: UInt64 = 3_600_000,
    onStall: @escaping (Int, String) -> Void
  ) {
    precondition(Thread.isMainThread, "MainThreadStallLog watches the thread it is made on: main")
    self.directory = directory
    thresholdNs = thresholdMs * 1_000_000
    self.cap = cap
    windowNs = windowMs * 1_000_000
    self.onStall = onStall
    var arm64: Int32 = 0
    var size = MemoryLayout<Int32>.size
    chip = sysctlbyname("hw.optional.arm64", &arm64, &size, nil, 0) == 0 && arm64 == 1 ? "apple" : "intel"
    mainThread = pthread_mach_thread_np(pthread_self())
    lock = UnsafeMutablePointer<os_unfair_lock>.allocate(capacity: 1)
    lock.initialize(to: os_unfair_lock())
    lastBeat = Self.now()
    frames = UnsafeMutablePointer<UInt>.allocate(capacity: maxFrames)
    record = UnsafeMutablePointer<UInt>.allocate(capacity: 2)
    stateWords = UnsafeMutableRawPointer(state).assumingMemoryBound(to: natural_t.self)
    stateCount = mach_msg_type_number_t(MemoryLayout.size(ofValue: state.pointee) / MemoryLayout<natural_t>.size)
  }

  /// Watcher wake-ups so far, for the check: none while main waits.
  var watcherWakes: Int {
    os_unfair_lock_lock(lock)
    defer { os_unfair_lock_unlock(lock) }
    return wakes
  }

  func start() {
    // Main is awake from the first of any activity's observers to the last of beforeWaiting's: a long
    // beforeWaiting observer (Core Animation's commit) is main at work, not main waiting.
    let awake = CFRunLoopObserverCreateWithHandler(
      nil, CFRunLoopActivity.allActivities.subtracting(.beforeWaiting).rawValue, true, CFIndex.min
    ) { [self] _, _ in beat(waiting: false) }
    let asleep = CFRunLoopObserverCreateWithHandler(
      nil, CFRunLoopActivity.beforeWaiting.rawValue, true, CFIndex.max
    ) { [self] _, _ in beat(waiting: true) }
    CFRunLoopAddObserver(CFRunLoopGetMain(), awake, .commonModes)
    CFRunLoopAddObserver(CFRunLoopGetMain(), asleep, .commonModes)
    let watcher = Thread { [self] in watch() }
    watcher.name = "harness.stall-log"
    // Not utility: macOS gives a utility thread's sleeps about 100 ms of slack, so a stall just over the threshold
    // was over before it was sampled. The watcher sleeps nearly always, so the higher class costs nothing.
    watcher.qualityOfService = .userInitiated
    watcher.start()
  }

  private static func now() -> UInt64 { clock_gettime_nsec_np(CLOCK_UPTIME_RAW) }

  /// On main, at each run-loop activity: a stamp and the waiting flag, and the watcher's wake on main's waking.
  private func beat(waiting nowWaiting: Bool) {
    os_unfair_lock_lock(lock)
    // Read under the lock here and in `watch`, so what the watcher takes for a stall main records as one.
    let now = Self.now()
    if !waiting && now &- lastBeat > thresholdNs && ended.count < maxEnded {
      ended.append((from: lastBeat, ns: now &- lastBeat, usage: usage()))
    }
    let wakeWatcher = parked && !nowWaiting
    if wakeWatcher { parked = false }
    lastBeat = now
    waiting = nowWaiting
    os_unfair_lock_unlock(lock)
    if wakeWatcher { wake.signal() }
  }

  /// What tells a stall's kind: much computing is our own work, many pages is memory, neither is a wait. Both count
  /// from the start of main and of the app, in milliseconds and in pages read from disk or decompressed; a page the
  /// compressor had swapped out counts once.
  private struct Usage {
    var cpuMs = 0
    var pages = 0
  }

  /// The usage so far, by three kernel calls: 3 µs in all, some ms when other threads map memory just then. Main makes
  /// them only once a stall is over, and under the lock, which nothing but the watcher waits for. Never called while
  /// main is suspended.
  private func usage() -> Usage {
    func read<Info>(_ info: inout Info, _ call: (task_info_t, inout mach_msg_type_number_t) -> kern_return_t) {
      var count = mach_msg_type_number_t(MemoryLayout<Info>.size / MemoryLayout<integer_t>.size)
      let words = Int(count)
      withUnsafeMutablePointer(to: &info) {
        $0.withMemoryRebound(to: integer_t.self, capacity: words) { _ = call($0, &count) }
      }
    }
    var thread = thread_basic_info()
    var events = task_events_info()
    var memory = task_vm_info()
    read(&thread) { thread_info(mainThread, thread_flavor_t(THREAD_BASIC_INFO), $0, &$1) }
    read(&events) { task_info(mach_task_self_, task_flavor_t(TASK_EVENTS_INFO), $0, &$1) }
    read(&memory) { task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &$1) }
    let (user, system) = (thread.user_time, thread.system_time)
    return Usage(
      cpuMs: Int(user.seconds + system.seconds) * 1000 + Int(user.microseconds + system.microseconds) / 1000,
      pages: Int(events.pageins) + Int(memory.decompressions))
  }

  /// A stall main was sampled in: the beat it began at, the usage at the sample, the count of `frames`, and where,
  /// once `locate` named it.
  private struct Stall {
    let from: UInt64
    var usage: Usage?
    var count = 0
    var place = "other"
    var at = "?"
    var interimWritten = false
  }

  private func watch() {
    bindSuspendedCalls()
    var stall: Stall?
    while true {
      os_unfair_lock_lock(lock)
      wakes += 1
      let now = Self.now()
      let (beat, isWaiting, ended) = (lastBeat, waiting, ended)
      self.ended = []
      let age = now &- beat
      let park = isWaiting && age >= lookNs && ended.isEmpty
      parked = park
      os_unfair_lock_unlock(lock)

      if !ended.isEmpty {
        for (from, ns, usage) in ended {
          // Not sampled when the watcher itself could not run, as when the computer pages: told without its place.
          var sampled = stall?.from == from ? stall! : Stall(from: from)
          if !sampled.interimWritten { locate(&sampled) }
          let ms = Int(ns / 1_000_000)
          // From the sample on: what the first 250 ms took is not in them. Below 0 when main ended in the middle of
          // the interim line.
          let used = sampled.usage.map {
            " · cpu=\(usage.cpuMs - $0.cpuMs) ms · pages=\(max(0, usage.pages - $0.pages))"
          }
          write("\(ms) ms" + (used ?? ""), sampled, final: true)
          DispatchQueue.main.async { [onStall] in onStall(ms, sampled.place) }
        }
        stall = nil
      } else if park {
        wake.wait()
      } else if isWaiting || age <= thresholdNs {
        // No stall can cross the threshold sooner; 1 ms later it has.
        sleep(isWaiting ? thresholdNs : thresholdNs &- age &+ 1_000_000)
      } else if stall?.from != beat {
        stall = sample(from: beat)
      } else {
        if stall?.interimWritten == false && age >= interimNs {
          stall!.interimWritten = true
          let before = self.usage().pages
          locate(&stall!)
          write("over \(interimNs / 1_000_000) ms so far", stall!, final: false)
          // What this line brought back is not the hold's.
          stall!.usage?.pages += self.usage().pages - before
        }
        sleep(lookNs)
      }
    }
  }

  private func sleep(_ ns: UInt64) {
    var pause = timespec(tv_sec: Int(ns / 1_000_000_000), tv_nsec: Int(ns % 1_000_000_000))
    nanosleep(&pause, nil)
  }

  /// Samples the stall that began at [beat], or nil when it ended meanwhile: the stack may be main's next work.
  private func sample(from beat: UInt64) -> Stall? {
    let count = sampleMain()
    let usage = usage()
    os_unfair_lock_lock(lock)
    let ended = lastBeat != beat
    os_unfair_lock_unlock(lock)
    return ended ? nil : Stall(from: beat, usage: usage, count: count)
  }

  /// Names where [stall] was sampled, from `frames`, which hold it until the next sample. As late as its line allows,
  /// after main's own reading: the lookup brings pages back itself, hundreds on a computer short of memory, and a
  /// wait would read as one.
  private func locate(_ stall: inout Stall) {
    let sampled = symbolize(stall.count)
    stall.place = Self.place(of: sampled)
    let at = sampled.prefix(printedFrames).map(\.text).joined(separator: " < ")
    if !at.isEmpty { stall.at = at }
  }

  /// Suspends main, walks its stack into `frames` and resumes it; the count of frames. The first is where main is,
  /// the second the caller of a call without a frame record, for `symbolize` to keep or drop, and then the frame
  /// records' chain.
  ///
  /// Main may be suspended holding any lock: malloc's, the loader's, the Swift runtime's, this log's own. So between
  /// the suspend and the resume there are kernel calls and arithmetic only; anything that may allocate, lock or
  /// first set itself up would wait for main for good.
  @inline(never)
  private func sampleMain() -> Int {
    guard thread_suspend(mainThread) == KERN_SUCCESS else { return 0 }
    var count = 0
    var stateSize = stateCount
    if thread_get_state(mainThread, thread_state_flavor_t(stateFlavor), stateWords, &stateSize) == KERN_SUCCESS {
      // Clears pointer authentication's signature (arm64e system libraries) and the mark Swift sets in the frame
      // record of an async function.
      let addressMask: UInt = 0x0000_7FFF_FFFF_FFFF
      #if arch(arm64)
        frames[0] = UInt(state.pointee.__pc) & addressMask
        frames[1] = UInt(state.pointee.__lr) & addressMask
        var fp = UInt(state.pointee.__fp) & addressMask
      #elseif arch(x86_64)
        frames[0] = UInt(state.pointee.__rip)
        frames[1] = readRecord(at: UInt(state.pointee.__rsp)) ? record[0] & addressMask : 0
        var fp = UInt(state.pointee.__rbp) & addressMask
      #endif
      count = 2
      while count < maxFrames && fp != 0 && fp & 7 == 0 && readRecord(at: fp) {
        let next = record[0] & addressMask
        let returnAddress = record[1] & addressMask
        if returnAddress == 0 { break }
        frames[count] = returnAddress
        count += 1
        // The chain runs up the stack; anything else is not a frame.
        if next <= fp { break }
        fp = next
      }
    }
    thread_resume(mainThread)
    return count
  }

  /// Makes each call `sampleMain` makes while main is suspended once before, on nothing: each answers with an error.
  /// The Intel app is linked to look a system call up at its first use, which may take the loader's lock, and main
  /// may be suspended holding it.
  private func bindSuspendedCalls() {
    var stateSize = stateCount
    _ = thread_get_state(thread_act_t(MACH_PORT_NULL), thread_state_flavor_t(stateFlavor), stateWords, &stateSize)
    _ = readRecord(at: 0)
    _ = thread_resume(thread_act_t(MACH_PORT_NULL))
  }

  /// Reads two words of main's stack into `record`, through the kernel, so a bad address is refused, never a fault.
  @inline(__always)
  private func readRecord(at address: UInt) -> Bool {
    let size = vm_size_t(2 * MemoryLayout<UInt>.size)
    var read: vm_size_t = 0
    return vm_read_overwrite(
      mach_task_self_, vm_address_t(address), size, vm_address_t(UInt(bitPattern: record)), &read) == KERN_SUCCESS
      && read == size
  }

  /// A sampled frame, symbolized once main runs again.
  struct Frame {
    enum Owner { case app, dart, flutter, system }

    /// `image`symbol+0xoffset`, or `image+0xoffset` where the image exports no symbol before it, so a Dart frame in
    /// App.framework is found offline in that release's symbols.
    let text: String
    /// The symbol as the plain call the place rules name.
    let call: String
    let owner: Owner

    init(image: String, symbol: String?, offset: UInt, owner: Owner) {
      text = image + (symbol.map { "`" + $0 } ?? "") + "+0x" + String(offset, radix: 16)
      call = symbol.map(MainThreadStallLog.call) ?? ""
      self.owner = owner
    }
  }

  private func symbolize(_ count: Int) -> [Frame] {
    var sampled = (0..<count).map { symbolize(frames[$0]) }
    // A system call's stub leaves no frame record, so the chain begins past its caller. Elsewhere the second is stale.
    if count > 1 && (!sampled[0].text.hasPrefix("libsystem_kernel.dylib`") || sampled[1].text.hasPrefix("?")) {
      sampled.remove(at: 1)
    }
    return sampled
  }

  private func symbolize(_ address: UInt) -> Frame {
    var info = Dl_info()
    guard dladdr(UnsafeRawPointer(bitPattern: address), &info) != 0, let file = info.dli_fname else {
      // No code is there, so the word may be anything from the stack: it stays out of the line.
      return Frame(image: "?", symbol: nil, offset: 0, owner: .system)
    }
    let path = String(cString: file)
    let owner: Frame.Owner =
      UInt(bitPattern: info.dli_fbase) == ownImage
      ? .app
      : path.contains("/App.framework/") ? .dart : path.contains("/FlutterMacOS.framework/") ? .flutter : .system
    let symbol = info.dli_saddr == nil ? nil : info.dli_sname.map { String(cString: $0) }
    let start = symbol == nil ? info.dli_fbase : info.dli_saddr
    return Frame(
      image: path.split(separator: "/").last.map(String.init) ?? "?", symbol: symbol,
      offset: address &- UInt(bitPattern: start), owner: owner)
  }

  /// [symbol] as the plain call the rules name: `__open_nocancel`, `stat64`, `select$DARWIN_EXTSN`,
  /// `_dispatch_semaphore_wait_slow` and `semaphore_wait_trap` are `open`, `stat`, `select`,
  /// `dispatch_semaphore_wait` and `semaphore_wait`.
  fileprivate static func call(_ symbol: String) -> String {
    var name = Substring(symbol.drop { $0 == "_" })
    if let dollar = name.firstIndex(of: "$") { name = name[..<dollar] }
    for suffix in ["_nocancel", "_slow", "_trap", "64"] where name.hasSuffix(suffix) {
      name = name.dropLast(suffix.count)
    }
    return String(name)
  }

  // The places are shared with the count (#6256): change their names only together with it.

  /// A place told by any system frame's image or symbol, wherever in the stack.
  private static let placesByMark = [
    ("clipboard", ["Pasteboard", "PBOX"]),
    ("webview", ["WebKit", "WKWebView"]),
    ("text_layout", ["CoreText", "NSLayoutManager", "TextLayout", "ParagraphLayout"]),
  ]
  /// A place told by the innermost call. A trailing `*` here and below takes any call it begins.
  private static let placesByCall = [
    ("process_start", ["posix_spawn", "fork", "execve", "vfork"]),
    ("file_sync", ["fsync", "fcntl"]),
    (
      "file_io",
      [
        "open", "openat", "read", "pread", "write", "pwrite", "stat", "lstat", "fstat", "getattrlist",
        "getdirentries", "close", "unlink", "rename", "mkdir",
      ]
    ),
    ("socket_wait", ["recv*", "send*", "connect", "accept", "select", "poll"]),
  ]
  /// The calls Flutter waits for its raster thread in: locks, and its own run loop while a window resizes.
  private static let rasterWaits = [
    "semaphore_wait", "semaphore_timedwait", "psynch_cvwait", "dispatch_sync_f", "dispatch_sync_wait", "CFRunLoopRun*",
  ]

  /// The place [frames], innermost first, were held in.
  static func place(of frames: [Frame]) -> String {
    // Outward of the app's entry is only how the process started, the app's own `main` included.
    let frames = frames.prefix { $0.call != "NSApplicationMain" && $0.call != "main" }
    for (place, marks) in placesByMark
    where frames.contains(where: { frame in frame.owner == .system && marks.contains { frame.text.contains($0) } }) {
      return place
    }
    for (place, calls) in placesByCall where frames.first.map({ isOne($0, of: calls) }) == true { return place }
    // Our own code nearest to where main was held names the rest.
    guard let nearest = frames.firstIndex(where: { $0.owner != .system }) else { return "other" }
    if frames[nearest].owner == .flutter && frames[..<nearest].contains(where: { isOne($0, of: rasterWaits) }) {
      // Called straight from Dart, a wait in Flutter's image is the Dart runtime's: a garbage collection's helpers.
      let caller = frames[nearest...].first { $0.owner != .flutter }
      return caller?.owner == .dart ? "dart" : "raster_wait"
    }
    switch frames.first(where: { $0.owner == .app || $0.owner == .dart })?.owner {
    case .app: return "swift_handler"
    case .dart: return "dart"
    default: return "other"
    }
  }

  private static func isOne(_ frame: Frame, of calls: [String]) -> Bool {
    calls.contains { $0.hasSuffix("*") ? frame.call.hasPrefix($0.dropLast()) : frame.call == $0 }
  }

  /// Writes [stall], held [length] with its usage, as an app log line if the hour has room, after the count of the
  /// stalls it had no room for. A final line with no room counts its stall as not written.
  private func write(_ length: String, _ stall: Stall, final: Bool) {
    var lines: [String] = []
    if notWritten > 0 && admit() {
      let stalls = notWritten == 1 ? "stall" : "stalls"
      lines.append(
        "\(notWritten) \(stalls) over \(thresholdNs / 1_000_000) ms not written · \(cap) lines an hour at most")
      notWritten = 0
    }
    if admit() {
      lines.append("main thread held \(length) · place=\(stall.place) · chip=\(chip) · at \(stall.at)")
    } else if final {
      notWritten += 1
    }
    if !lines.isEmpty { append(lines) }
  }

  /// Takes one of the hour's `cap` lines, if one is free.
  private func admit() -> Bool {
    let now = Self.now()
    written.removeAll { now &- $0 >= windowNs }
    guard written.count < cap else { return false }
    written.append(now)
    return true
  }

  /// Appends [messages] to today's `app-YYYYMMDD.log` in one write, in FileAppLog's line format
  /// (`desktop/lib/logging/app_log.dart`): `[YYYY-MM-DD HH:MM:SS] WARN  stall   <message>`.
  private func append(_ messages: [String]) {
    var clock = time(nil)
    var local = tm()
    localtime_r(&clock, &local)
    func format(_ pattern: String) -> String {
      var text = [CChar](repeating: 0, count: 64)
      strftime(&text, text.count, pattern, &local)
      return String(cString: text)
    }
    let stamp = format("[%Y-%m-%d %H:%M:%S]")
    let text = messages.map { "\(stamp) WARN  stall   \($0)\n" }.joined()
    let file = open(directory + format("/app-%Y%m%d.log"), O_WRONLY | O_CREAT | O_APPEND | O_CLOEXEC, 0o666)
    guard file >= 0 else { return }
    _ = Darwin.write(file, text, text.utf8.count)
    close(file)
  }
}
