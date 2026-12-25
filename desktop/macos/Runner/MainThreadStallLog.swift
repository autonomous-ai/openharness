import Darwin
import Foundation

/// Writes a line to the app's own log when the main thread is held for over 250 ms: how long, and the place it was
/// held, as code locations only, never content (#6256). The app's Dart runs on this thread, so a held main thread is a
/// window that stands still; the line is written from a thread of its own, so it is written while main is still held.
///
/// Main only stamps a beat at each run-loop activity. A watcher thread reads the beats: parked while main waits (an
/// idle app wakes it never), polling while main works. At the threshold's crossing it samples main's stack once.
///
/// Foundation and Darwin only, so `check_native_window.sh --stall-log` builds it alone.
final class MainThreadStallLog {
  /// The app's one log, from `start(directory:)`.
  private(set) static var shared: MainThreadStallLog?

  /// Starts the app's log into [directory], the app log's own folder. Called on main, once: a second call does
  /// nothing.
  static func start(directory: String) {
    guard shared == nil else { return }
    let log = MainThreadStallLog(directory: directory)
    shared = log
    log.start()
  }

  private let directory: String
  private let thresholdNs: UInt64
  private let pollNs: UInt64
  private let cap: Int
  private let windowNs: UInt64
  /// A stall still held at this length writes a line before it ends, so a forced quit still leaves one.
  private let interimNs: UInt64 = 2_000_000_000
  /// Frames kept in a line: the innermost, where main was held.
  private let maxFrames = 12

  private let mainThread: thread_act_t
  private let lock: UnsafeMutablePointer<os_unfair_lock>
  private let wake = DispatchSemaphore(value: 0)

  // Guarded by `lock`: written by main's observers, read by the watcher.
  private var lastBeat: UInt64
  private var waiting = false
  private var parked = false
  /// The last gap between two beats over the threshold while main was not waiting, and the beat it began at: the
  /// held time, measured on main itself rather than by the watcher's poll.
  private var heldFrom: UInt64 = 0
  private var heldNs: UInt64 = 0
  private var wakes = 0

  // Preallocated, so nothing is allocated while main is suspended (it may be suspended holding malloc's lock).
  private let frames: UnsafeMutablePointer<UInt>
  private let frameRead: UnsafeMutablePointer<UInt>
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
  private var oldestWritten = 0
  private var notWritten = 0

  /// The constants are injected only by the check. Call on main: it is the thread watched.
  init(
    directory: String, thresholdMs: UInt64 = 250, pollMs: UInt64 = 100, cap: Int = 30,
    windowMs: UInt64 = 3_600_000
  ) {
    precondition(Thread.isMainThread, "MainThreadStallLog watches the thread it is made on: main")
    self.directory = directory
    thresholdNs = thresholdMs * 1_000_000
    pollNs = pollMs * 1_000_000
    self.cap = cap
    windowNs = windowMs * 1_000_000
    mainThread = pthread_mach_thread_np(pthread_self())
    lock = UnsafeMutablePointer<os_unfair_lock>.allocate(capacity: 1)
    lock.initialize(to: os_unfair_lock())
    lastBeat = Self.now()
    frames = UnsafeMutablePointer<UInt>.allocate(capacity: maxFrames)
    frameRead = UnsafeMutablePointer<UInt>.allocate(capacity: 2)
    stateWords = UnsafeMutableRawPointer(state).bindMemory(
      to: natural_t.self, capacity: MemoryLayout.size(ofValue: state.pointee) / MemoryLayout<natural_t>.size)
    stateCount = mach_msg_type_number_t(MemoryLayout.size(ofValue: state.pointee) / MemoryLayout<natural_t>.size)
    written.reserveCapacity(cap)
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
    // Not utility: macOS gives a utility thread's sleeps about 100 ms of slack, so a 100 ms poll came at 200 and
    // the crossing was missed. The watcher sleeps nearly always, so the higher class costs nothing.
    watcher.qualityOfService = .userInitiated
    watcher.start()
  }

  private static func now() -> UInt64 { clock_gettime_nsec_np(CLOCK_UPTIME_RAW) }

  /// On main, at each run-loop activity: a stamp and the waiting flag, and the watcher's wake on main's waking.
  private func beat(waiting nowWaiting: Bool) {
    let now = Self.now()
    os_unfair_lock_lock(lock)
    if !waiting && now &- lastBeat > thresholdNs {
      heldFrom = lastBeat
      heldNs = now &- lastBeat
    }
    let wakeWatcher = waiting && !nowWaiting && parked
    if wakeWatcher { parked = false }
    lastBeat = now
    waiting = nowWaiting
    os_unfair_lock_unlock(lock)
    if wakeWatcher { wake.signal() }
  }

  private func watch() {
    var stallFrom: UInt64?
    var place = ""
    var interimWritten = false
    while true {
      os_unfair_lock_lock(lock)
      wakes += 1
      let beat = lastBeat
      let isWaiting = waiting
      let from = heldFrom
      let held = heldNs
      os_unfair_lock_unlock(lock)
      let now = Self.now()

      if let start = stallFrom {
        if beat != start {
          let length = from == start ? held : now &- start
          write("main thread held \(length / 1_000_000) ms · at \(place)", final: true)
          stallFrom = nil
        } else if !interimWritten && now &- start >= interimNs {
          interimWritten = true
          write("main thread held over \(interimNs / 1_000_000) ms so far · at \(place)", final: false)
        }
      }
      if stallFrom == nil && !isWaiting && now &- beat > thresholdNs {
        stallFrom = beat
        interimWritten = false
        place = describe(sampleMain())
      }

      // Main has waited a whole poll: park until it wakes, so an idle app costs no wake-up at all.
      if stallFrom == nil && isWaiting && now &- beat >= pollNs {
        os_unfair_lock_lock(lock)
        let park = waiting
        if park { parked = true }
        os_unfair_lock_unlock(lock)
        if park {
          wake.wait()
          continue
        }
      }
      var sleepNs = pollNs
      if stallFrom == nil && !isWaiting && beat &+ thresholdNs >= now {
        // Wake at the crossing itself, so a stall just over the threshold is seen too.
        sleepNs = min(sleepNs, beat &+ thresholdNs &- now &+ 1_000_000)
      }
      var pause = timespec(tv_sec: Int(sleepNs / 1_000_000_000), tv_nsec: Int(sleepNs % 1_000_000_000))
      nanosleep(&pause, nil)
    }
  }

  /// Suspends main, walks its frame-pointer chain into `frames`, and resumes it; the count of frames. Between the
  /// suspend and the resume nothing allocates, locks or logs, and every read of main's stack goes through
  /// vm_read_overwrite, so a bad frame pointer ends the walk instead of faulting.
  @inline(never)
  private func sampleMain() -> Int {
    guard thread_suspend(mainThread) == KERN_SUCCESS else { return 0 }
    var count = 0
    var stateSize = stateCount
    if thread_get_state(mainThread, thread_state_flavor_t(stateFlavor), stateWords, &stateSize) == KERN_SUCCESS {
      // A return address signed with pointer authentication (arm64e system libraries) loses its signature here.
      let addressMask: UInt = 0x0000_7FFF_FFFF_FFFF
      #if arch(arm64)
        let pc = UInt(state.pointee.__pc)
        var fp = UInt(state.pointee.__fp)
      #elseif arch(x86_64)
        let pc = UInt(state.pointee.__rip)
        var fp = UInt(state.pointee.__rbp)
      #endif
      frames[0] = pc & addressMask
      count = 1
      let frameSize = vm_size_t(2 * MemoryLayout<UInt>.size)
      while count < maxFrames && fp != 0 && fp & 7 == 0 {
        var read: vm_size_t = 0
        guard
          vm_read_overwrite(
            mach_task_self_, vm_address_t(fp), frameSize, vm_address_t(UInt(bitPattern: frameRead)), &read)
            == KERN_SUCCESS, read == frameSize
        else { break }
        let next = frameRead[0]
        let returnAddress = frameRead[1] & addressMask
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

  /// `image`symbol+0xoffset` for each frame, or `image+0xoffset` where the image exports no symbol before it, so a
  /// Dart frame in App.framework is found offline in that release's symbols.
  private func describe(_ count: Int) -> String {
    (0..<count).map { index -> String in
      let address = frames[index]
      var info = Dl_info()
      guard dladdr(UnsafeRawPointer(bitPattern: address), &info) != 0, let file = info.dli_fname else {
        return "?+0x" + String(address, radix: 16)
      }
      let image = String(cString: file).split(separator: "/").last.map(String.init) ?? "?"
      if let symbol = info.dli_sname, let start = info.dli_saddr {
        return "\(image)`\(String(cString: symbol))+0x" + String(address &- UInt(bitPattern: start), radix: 16)
      }
      return "\(image)+0x" + String(address &- UInt(bitPattern: info.dli_fbase), radix: 16)
    }.joined(separator: " < ")
  }

  /// Writes [message] as an app log line if the window has room, after the count of the stalls it had no room for.
  /// A final line with no room counts its stall as not written.
  private func write(_ message: String, final: Bool) {
    let now = Self.now()
    var lines: [String] = []
    if notWritten > 0 {
      guard admit(now) else {
        if final { notWritten += 1 }
        return
      }
      let stalls = notWritten == 1 ? "stall" : "stalls"
      lines.append("\(notWritten) \(stalls) over \(thresholdNs / 1_000_000) ms not written in the last hour")
      notWritten = 0
    }
    if admit(now) {
      lines.append(message)
    } else if final {
      notWritten += 1
    }
    if !lines.isEmpty { append(lines) }
  }

  /// Takes one of the window's `cap` lines, if one is free.
  private func admit(_ now: UInt64) -> Bool {
    if written.count < cap {
      written.append(now)
      return true
    }
    guard now &- written[oldestWritten] >= windowNs else { return false }
    written[oldestWritten] = now
    oldestWritten = (oldestWritten + 1) % cap
    return true
  }

  /// Appends [messages] to today's `app-YYYYMMDD.log` in one write, in FileAppLog's line format
  /// (`desktop/lib/logging/app_log.dart`): `[YYYY-MM-DD HH:MM:SS] WARN  stall   <message>`.
  private func append(_ messages: [String]) {
    var clock = time(nil)
    var local = tm()
    localtime_r(&clock, &local)
    let year = Int(local.tm_year) + 1900
    let month = Int(local.tm_mon) + 1
    let day = Int(local.tm_mday)
    let stamp = String(
      format: "%04d-%02d-%02d %02d:%02d:%02d", year, month, day, Int(local.tm_hour), Int(local.tm_min),
      Int(local.tm_sec))
    let text = messages.map { "[\(stamp)] WARN  stall   \($0)\n" }.joined()
    let path = directory + String(format: "/app-%04d%02d%02d.log", year, month, day)
    let file = open(path, O_WRONLY | O_CREAT | O_APPEND | O_CLOEXEC, 0o666)
    guard file >= 0 else { return }
    var bytes = Array(text.utf8)
    _ = Darwin.write(file, &bytes, bytes.count)
    close(file)
  }
}
