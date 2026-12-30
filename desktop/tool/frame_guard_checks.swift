// Appended to FrameGuard.swift by check_native_window.sh --frame-guard. A real Metal queue is held back with a shared
// event, so the GPU is as many frames behind as a case wants; nothing is drawn on screen and no window is made. The
// cases stand in for Flutter's surface manager with classes of its shape; the last asks the pinned Flutter's own.
import AppKit

private var frameCheckCount = 0
private var heldQueues: [HeldQueue] = []

/// Lets every held queue go: GPU work left waiting would outlive the check.
private func releaseQueues() { heldQueues.forEach { $0.finish(.max) } }

private func failFrames(_ message: String) -> Never {
  FileHandle.standardError.write(Data("frame guard: \(message)\n".utf8))
  releaseQueues()
  exit(1)
}

private func checkFrames(_ condition: Bool, _ message: @autoclosure () -> String) {
  guard condition else { failFrames(message()) }
  frameCheckCount += 1
}

private let device: MTLDevice = {
  guard let device = MTLCreateSystemDefaultDevice() else { failFrames("this Mac has no Metal device") }
  return device
}()

/// A queue whose GPU work waits for the check. The event's value is the last frame the GPU may finish. The system ends
/// such a wait itself after 5 seconds, so no case holds one near that long.
private final class HeldQueue {
  let queue = device.makeCommandQueue()!
  private let event = device.makeSharedEvent()!
  init() { heldQueues.append(self) }

  func finish(_ frame: UInt64) { event.signaledValue = max(event.signaledValue, frame) }

  /// Commits work of [frame], which the GPU can't start before `finish(frame)`.
  func commit(_ frame: UInt64, _ encode: (MTLCommandBuffer) -> Void = { _ in }) {
    let work = queue.makeCommandBuffer()!
    work.encodeWaitForEvent(event, value: frame)
    encode(work)
    work.commit()
  }
}

/// Stands in for Flutter's raster thread: never main, one thing at a time.
private let raster = DispatchQueue(label: "check.raster")

/// Runs [body] there and waits for it. Not `sync`, which would run it on main.
private func onRaster<T>(_ what: String, _ body: @escaping () -> T) -> T {
  var result: T?
  let done = DispatchSemaphore(value: 0)
  raster.async { result = body(); done.signal() }
  guard done.wait(timeout: .now() + 20) == .success else { failFrames("\(what) never ended") }
  return result!
}

private func waitUntil(_ what: String, _ condition: () -> Bool) {
  let deadline = DispatchTime.now() + 10
  while !condition() {
    if DispatchTime.now() > deadline { failFrames("timed out waiting until \(what)") }
    usleep(1_000)
  }
}

private let surfaceSelector = NSSelectorFromString("surfaceForSize:")
private let presentSelector = NSSelectorFromString("presentSurfaces:atTime:notify:")
private typealias AskSurface = @convention(c) (AnyObject, Selector, CGSize) -> AnyObject?
private typealias Present = @convention(c) (AnyObject, Selector, AnyObject, Double, AnyObject?) -> Void

private func askSurface(_ manager: AnyObject) -> AnyObject? {
  let method = class_getMethodImplementation(object_getClass(manager), surfaceSelector)!
  return unsafeBitCast(method, to: AskSurface.self)(manager, surfaceSelector, CGSize(width: 8, height: 8))
}

private func present(_ manager: AnyObject) {
  let method = class_getMethodImplementation(object_getClass(manager), presentSelector)!
  unsafeBitCast(method, to: Present.self)(manager, presentSelector, NSArray(), 0, nil)
}

/// A class with the methods and the variable the guard needs of FlutterSurfaceManager; nil leaves one out.
private func managerClass(
  _ name: String, surface: String? = "@32@0:8{CGSize=dd}16", present: String? = "v40@0:8@16d24@?32",
  queue: String? = "@\"<MTLCommandQueue>\""
) -> AnyClass {
  let made: AnyClass = objc_allocateClassPair(NSObject.self, name, 0)!
  let giveSurface: @convention(block) (AnyObject, CGSize) -> AnyObject? = { manager, _ in manager }
  let takeFrame: @convention(block) (AnyObject, AnyObject, Double, AnyObject?) -> Void = { _, _, _, _ in }
  if let surface { class_addMethod(made, surfaceSelector, imp_implementationWithBlock(giveSurface), surface) }
  if let present { class_addMethod(made, presentSelector, imp_implementationWithBlock(takeFrame), present) }
  if let queue { class_addIvar(made, "_commandQueue", 8, 3, queue) }
  objc_registerClassPair(made)
  return made
}

private func makeManager(_ managerClass: AnyClass, _ queue: MTLCommandQueue) -> AnyObject {
  let made = (managerClass as! NSObject.Type).init()
  object_setIvar(made, class_getInstanceVariable(managerClass, "_commandQueue")!, queue)
  return made
}

/// Draws as Impeller does: a frame's bytes go through one of four slots, taken in turn without asking the GPU, which
/// copies them out when it gets there.
private final class Renderer {
  let gpu = HeldQueue()
  let manager: AnyObject
  private let slots = device.makeBuffer(length: 4 * 4, options: .storageModeShared)!
  private let picture = device.makeBuffer(length: 4 * 64, options: .storageModeShared)!
  private let drawn = DispatchSemaphore(value: 0)
  private var frame = 0

  init(_ managerClass: AnyClass) { manager = makeManager(managerClass, gpu.queue) }

  /// Starts the next frame on the raster thread.
  func draw() {
    frame += 1
    let frame = frame
    raster.async { [self] in
      _ = askSurface(manager)
      let slot = (frame - 1) % 4
      slots.contents().storeBytes(of: UInt32(frame), toByteOffset: slot * 4, as: UInt32.self)
      gpu.commit(UInt64(frame)) { work in
        let copy = work.makeBlitCommandEncoder()!
        copy.copy(from: slots, sourceOffset: slot * 4, to: picture, destinationOffset: frame * 4, size: 4)
        copy.endEncoding()
      }
      present(manager)
      drawn.signal()
    }
  }

  func isDrawn(within time: DispatchTimeInterval) -> Bool { drawn.wait(timeout: .now() + time) == .success }

  /// What the GPU copied for each frame so far: its own number, unless a later frame wrote over its slot.
  func pictures() -> [Int] {
    gpu.finish(.max)
    let last = gpu.queue.makeCommandBuffer()!
    last.commit()
    last.waitUntilCompleted()
    return (1...frame).map { Int(picture.contents().load(fromByteOffset: $0 * 4, as: UInt32.self)) }
  }
}

/// The fault itself: with the GPU held, frame 5 takes the slot of frame 1.
private func checkSlotsAreNotReused() {
  let guarded: AnyClass = managerClass("CheckGuardedManager")
  let isWrapped = FrameGuard.wrap(guarded, limit: .seconds(15))
  let renderer = Renderer(guarded)
  for frame in 1...4 {
    renderer.draw()
    checkFrames(renderer.isDrawn(within: .seconds(5)), "frame \(frame) has a slot of its own and is drawn at once")
  }
  var early: [Int] = []
  for frame in 5...9 {
    renderer.draw()
    let isEarly = renderer.isDrawn(within: .milliseconds(100))
    if isEarly { early.append(frame) }
    renderer.gpu.finish(UInt64(frame - 4))
    if !isEarly {
      checkFrames(renderer.isDrawn(within: .seconds(5)), "frame \(frame) is drawn once frame \(frame - 4) is finished")
    }
  }
  let pictures = renderer.pictures()
  checkFrames(
    pictures == Array(1...9) && early.isEmpty,
    "frames \(early) were drawn into a slot the GPU still had to read; it copied \(pictures), not \(Array(1...9))")
  checkFrames(isWrapped, "a class of the expected shape is wrapped")
}

/// Past the limit the frame goes on, its other layers with it, and the next frame waits again.
private func checkTimeLimit() {
  let gpu = HeldQueue()
  let frames = FrameGuard.Frames(limit: .milliseconds(50))
  gpu.commit(1)
  for _ in 1...4 { frames.mark(on: gpu.queue) }
  let first = onRaster("the wait") { frames.waitForSlot() }
  checkFrames(
    first.map { $0.ranOut && $0.ms >= 50 && $0.unfinished == 4 } == true,
    "a frame goes on at the limit when the GPU never finishes: \(String(describing: first))")
  let second = onRaster("the second layer") { frames.waitForSlot() }
  checkFrames(second == nil, "the frame's next layer doesn't wait again: \(String(describing: second))")
  frames.mark(on: gpu.queue)
  let next = onRaster("the next frame") { frames.waitForSlot() }
  checkFrames(next.map { $0.ranOut && $0.unfinished == 5 } == true, "the next frame waits: \(String(describing: next))")
  gpu.finish(1)
  waitUntil("the GPU has caught up") { frames.unfinished == 0 }
  checkFrames(onRaster("a frame after") { frames.waitForSlot() } == nil, "nothing stays behind once it has caught up")
}

private func checkMainNeverWaits() {
  let wrapped: AnyClass = managerClass("CheckMainManager")
  checkFrames(FrameGuard.wrap(wrapped, limit: .seconds(15)), "the class for main is wrapped")
  let gpu = HeldQueue()
  let onMain = makeManager(wrapped, gpu.queue)
  gpu.commit(1)
  for _ in 1...6 {
    _ = askSurface(onMain)
    present(onMain)
  }
  let frames = FrameGuard.frames(of: gpu.queue, limit: .seconds(15))
  checkFrames(frames.unfinished == 6, "main's frames are marked: \(frames.unfinished)")
  checkFrames(frames.waitForSlot() == nil, "main doesn't wait")
  gpu.finish(1)
}

private func checkKeepingUp() {
  let queue = device.makeCommandQueue()!
  let frames = FrameGuard.Frames(limit: .seconds(15))
  var waits = 0
  for _ in 1...200 {
    if onRaster("a frame", { frames.waitForSlot() }) != nil { waits += 1 }
    frames.mark(on: queue)
    let last = queue.makeCommandBuffer()!
    last.commit()
    last.waitUntilCompleted()
    waitUntil("the frame is finished") { frames.unfinished == 0 }
  }
  checkFrames(waits == 0, "a GPU that keeps up is never waited for: \(waits) waits")
}

/// One line when running out begins, none again before the GPU has caught up, five a run.
private func checkLines() {
  let gpu = HeldQueue()
  let frames = FrameGuard.Frames(limit: .milliseconds(5))
  var news: [[Bool]] = []
  for episode in 1...7 {
    gpu.commit(UInt64(episode))
    for _ in 1...3 { frames.mark(on: gpu.queue) }
    news.append((1...3).map { _ in
      frames.mark(on: gpu.queue)
      let wait = onRaster("a wait") { frames.waitForSlot() }
      checkFrames(wait?.ranOut == true, "the GPU is behind in episode \(episode): \(String(describing: wait))")
      return wait!.isNews
    })
    gpu.finish(UInt64(episode))
    waitUntil("the GPU has caught up") { frames.unfinished == 0 }
  }
  let once = [true, false, false], never = [false, false, false]
  checkFrames(news == Array(repeating: once, count: 5) + [never, never], "the lines written: \(news)")
}

private func implementations(_ managerClass: AnyClass) -> [IMP?] {
  [surfaceSelector, presentSelector].map { class_getInstanceMethod(managerClass, $0).map(method_getImplementation) }
}

private func checkNotInstalled() {
  let shapes: [(String, AnyClass)] = [
    ("without surfaceForSize:", managerClass("CheckNoSurface", surface: nil)),
    ("without presentSurfaces:", managerClass("CheckNoPresent", present: nil)),
    ("with another size type", managerClass("CheckSize", surface: "@24@0:8{CGSize=ff}16")),
    ("with another time type", managerClass("CheckTime", present: "v36@0:8@16f24@?28")),
    ("without its queue", managerClass("CheckNoQueue", queue: nil)),
    ("with another queue type", managerClass("CheckQueue", queue: "@\"<MTLDevice>\"")),
  ]
  for (what, shape): (String, AnyClass) in shapes {
    let before = implementations(shape)
    checkFrames(!FrameGuard.wrap(shape) && implementations(shape) == before, "a class \(what) is left as it was")
  }
  checkFrames(!FrameGuard.wrap(nil), "no class, no guard")
}

/// What FlutterSurfaceManager asks of its view. It holds the GPU from here on: earlier, the manager's own wait for its
/// work to be scheduled would wait for the event as well.
private final class PresentDelegate: NSObject {
  let gpu = HeldQueue()
  var presented = 0
  @objc(onPresent:withBlock:delay:) func onPresent(_ size: CGSize, block: AnyObject, delay: Double) {
    presented += 1
    gpu.commit(1)
  }
}

/// The pinned Flutter's own class, last: from here on it is wrapped.
private func checkPinnedFlutter() {
  guard let flutters = NSClassFromString("FlutterSurfaceManager") else { failFrames("no FlutterSurfaceManager") }
  let before = implementations(flutters)
  FrameGuard.install(info: ["FLTEnableImpeller": false])
  checkFrames(implementations(flutters) == before, "a build that draws with Skia is left as it was")
  FrameGuard.install(info: nil)
  let wrapped = implementations(flutters)
  checkFrames(zip(before, wrapped).allSatisfy { $0 != $1 }, "the pinned Flutter's two methods are wrapped")
  FrameGuard.install(info: nil)
  checkFrames(implementations(flutters) == wrapped, "a second install does nothing")

  typealias Alloc = @convention(c) (AnyClass, Selector) -> Unmanaged<AnyObject>
  typealias Make = @convention(c) (
    Unmanaged<AnyObject>, Selector, MTLDevice, MTLCommandQueue, CALayer, AnyObject, Bool
  ) -> Unmanaged<AnyObject>
  let alloc = NSSelectorFromString("alloc")
  let make = NSSelectorFromString("initWithDevice:commandQueue:layer:delegate:wideGamut:")
  guard let makeMethod = class_getMethodImplementation(flutters, make),
    let allocMethod = class_getMethodImplementation(object_getClass(flutters), alloc)
  else { failFrames("FlutterSurfaceManager is made another way") }
  let delegate = PresentDelegate()
  let queue = delegate.gpu.queue
  let empty = unsafeBitCast(allocMethod, to: Alloc.self)(flutters, alloc)
  let real = unsafeBitCast(makeMethod, to: Make.self)(empty, make, device, queue, CALayer(), delegate, false)
    .takeRetainedValue()
  let surface = onRaster("Flutter's own frame") {
    let surface = askSurface(real)
    present(real)
    return surface.map { NSStringFromClass(type(of: $0)) }
  }
  checkFrames(
    surface == "FlutterSurface" && delegate.presented == 1,
    "Flutter's own methods still run: \(String(describing: surface)), presented \(delegate.presented)")
  let frames = FrameGuard.frames(of: queue, limit: .milliseconds(500))
  checkFrames(frames.unfinished == 1, "the frame is marked on Flutter's own queue: \(frames.unfinished)")
}

checkSlotsAreNotReused()
checkTimeLimit()
checkMainNeverWaits()
checkKeepingUp()
checkLines()
checkNotInstalled()
checkPinnedFlutter()
releaseQueues()
print("frame guard: \(frameCheckCount) checks passed")
