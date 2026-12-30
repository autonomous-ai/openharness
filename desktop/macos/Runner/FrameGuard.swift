import Cocoa
import Metal
import os

/// Keeps Flutter from drawing so far ahead of the GPU that text stays garbled.
///
/// Impeller copies each frame's data, glyph pictures and the corners of the text among it, into upload memory with
/// four slots (`HostBuffer`, impeller/core/host_buffer.cc). It takes them in turn, one a frame, and never asks whether
/// the GPU is done with the one it takes. A GPU over four frames behind then copies a later frame's bytes into the
/// glyph atlas, and the atlas keeps a glyph once it has it: that text stays garbled.
///
/// The guard asks for Flutter. It wraps two methods of the private FlutterSurfaceManager (FlutterSurfaceManager.mm):
/// - `presentSurfaces:atTime:notify:`, once a frame, when all its GPU work is committed: it commits an empty command
///   buffer behind that work, the frame's mark. A queue's buffers finish in order, so once the mark is finished, the
///   GPU is done with the frame.
/// - `surfaceForSize:`, before anything of the next frame is drawn: it waits until the frame that had the slot before
///   is finished. It is called once for each of the frame's layers; after the first there is nothing left to wait for.
///
/// A mark says something only on the queue Impeller draws on. FlutterRenderer.mm makes that queue and hands the same
/// one to Impeller and to every surface manager, which keeps it in `_commandQueue`; the guard reads it there.
///
/// While the GPU keeps up, a frame costs one empty command buffer and a lock.
///
/// The class is engine-private, so it, both methods, their type encodings and the variable are checked first; if any
/// differs, nothing is replaced and the log says so. Delete this file once the pinned Flutter's upload memory waits
/// for the GPU itself, from 3.50 on.
enum FrameGuard {
  private static let log = Logger(
    subsystem: Bundle.main.bundleIdentifier ?? "ai.autonomous.harness",
    category: "FrameGuard"
  )
  private static var installed = false

  private typealias SurfaceForSize = @convention(c) (AnyObject, Selector, CGSize) -> AnyObject?
  private typealias PresentSurfaces = @convention(c) (AnyObject, Selector, AnyObject, Double, AnyObject?) -> Void

  /// How long a frame waits at most. A resize holds the main thread until the raster thread has presented a frame of
  /// the new size, for one second at most (ResizeSynchronizer.swift); half of that leaves such a frame the other half
  /// to be drawn in. Past the limit the frame is drawn anyway: a stuck GPU must not hang the app.
  private static let limit = DispatchTimeInterval.milliseconds(500)

  /// Call before the first FlutterViewController exists: the fault was seen from the first frames on. Main thread only;
  /// repeat calls are no-ops. A build that draws with Skia (Info.plist, read as FlutterDartProject.mm does) has no
  /// such upload memory and is left as it is.
  static func install(info: [String: Any]? = Bundle.main.infoDictionary) {
    dispatchPrecondition(condition: .onQueue(.main))
    guard !installed, (info?["FLTEnableImpeller"] as? NSNumber)?.boolValue != false else { return }
    installed = true
    if wrap(NSClassFromString("FlutterSurfaceManager")) {
      log.info("Installed")
    } else {
      log.error("Not installed: Flutter's surface manager has changed")
    }
  }

  /// Wraps the two methods of [managerClass], or leaves it as it is and answers false.
  static func wrap(_ managerClass: AnyClass?, limit: DispatchTimeInterval = limit) -> Bool {
    let surfaceSelector = NSSelectorFromString("surfaceForSize:")
    let presentSelector = NSSelectorFromString("presentSurfaces:atTime:notify:")
    let sizeType = String(cString: NSValue(size: .zero).objCType)
    guard
      let managerClass,
      let surfaceMethod = class_getInstanceMethod(managerClass, surfaceSelector),
      let presentMethod = class_getInstanceMethod(managerClass, presentSelector),
      let queueVariable = class_getInstanceVariable(managerClass, "_commandQueue"),
      types(of: surfaceMethod) == ["@", "@", ":", sizeType],
      types(of: presentMethod) == ["v", "@", ":", "@", "d", "@?"],
      ivar_getTypeEncoding(queueVariable).map({ String(cString: $0) }) == "@\"<MTLCommandQueue>\""
    else { return false }

    let surfaceForSize = unsafeBitCast(method_getImplementation(surfaceMethod), to: SurfaceForSize.self)
    let presentSurfaces = unsafeBitCast(method_getImplementation(presentMethod), to: PresentSurfaces.self)

    let waitThenGive: @convention(block) (AnyObject, CGSize) -> AnyObject? = { manager, size in
      if let queue = object_getIvar(manager, queueVariable) as? MTLCommandQueue,
        let wait = frames(of: queue, limit: limit).waitForSlot()
      {
        report(wait)
      }
      return surfaceForSize(manager, surfaceSelector, size)
    }
    let presentThenMark: @convention(block) (AnyObject, AnyObject, Double, AnyObject?) -> Void = {
      manager, surfaces, time, notify in
      presentSurfaces(manager, presentSelector, surfaces, time, notify)
      if let queue = object_getIvar(manager, queueVariable) as? MTLCommandQueue {
        frames(of: queue, limit: limit).mark(on: queue)
      }
    }
    method_setImplementation(surfaceMethod, imp_implementationWithBlock(waitThenGive))
    method_setImplementation(presentMethod, imp_implementationWithBlock(presentThenMark))
    return true
  }

  /// The debug line is for a run that streams the log to count the waits; the system doesn't keep it.
  private static func report(_ wait: Frames.Wait) {
    log.debug("Waited \(wait.ms) ms, \(wait.unfinished) frames unfinished, ran out \(wait.ranOut ? 1 : 0)")
    if wait.isNews {
      log.notice(
        "Drew on after \(wait.ms) ms with \(wait.unfinished) frames unfinished on the GPU; text may be garbled")
    }
  }

  private static var framesKey: UInt8 = 0
  private static let framesLock = NSLock()

  /// The frames marked on [queue]. They belong to the queue, not to a surface manager: views share both the queue and
  /// the upload memory.
  static func frames(of queue: MTLCommandQueue, limit: DispatchTimeInterval) -> Frames {
    framesLock.lock()
    defer { framesLock.unlock() }
    if let frames = objc_getAssociatedObject(queue, &framesKey) as? Frames { return frames }
    let frames = Frames(limit: limit)
    objc_setAssociatedObject(queue, &framesKey, frames, .OBJC_ASSOCIATION_RETAIN)
    return frames
  }

  /// The frames the GPU may still be working on, oldest first.
  ///
  /// A list, so it can't drift as a count can: each mark leaves it when the GPU is done, also after a GPU error, and
  /// whether or not a wait for it ran out. The engine presents every frame it draws unless its view is gone. Such a
  /// frame has no mark, so for the next four frames the guard may start to wait one frame too late; then it is exact
  /// again. A frame presented with nothing drawn takes no slot and only makes it wait one frame sooner.
  final class Frames {
    /// Frame N is drawn into the slot of frame N-4. Asked for its first surface, N has no mark yet, so N-3, N-2 and
    /// N-1 may be unfinished; a fourth in the list means N-4 is.
    private static let mostUnfinished = 3

    private final class Mark {
      let finished = DispatchGroup()
      var isFinished = false
      init() { finished.enter() }
    }

    struct Wait {
      let ms: Int
      /// When the wait began.
      let unfinished: Int
      let ranOut: Bool
      /// Whether running out goes to the log: once until the GPU has caught up, and `linesLeft` a run.
      let isNews: Bool
    }

    private let limit: DispatchTimeInterval
    private let lock = NSLock()
    private var marks: [Mark] = []
    /// The newest mark when a wait ran out: until another follows it, the same frame is being drawn, and its other
    /// layers don't wait again.
    private var ranOutAt: Mark?
    private var isBehind = false
    private var linesLeft = 5

    init(limit: DispatchTimeInterval) { self.limit = limit }

    var unfinished: Int {
      lock.lock()
      defer { lock.unlock() }
      return marks.count
    }

    /// Marks the end of the frame whose work was just committed to [queue].
    func mark(on queue: MTLCommandQueue) {
      guard let buffer = queue.makeCommandBuffer() else { return }
      let mark = Mark()
      buffer.addCompletedHandler { [self] _ in
        lock.lock()
        mark.isFinished = true
        // From the front only: what is left starts with the oldest unfinished frame, whatever order they end in.
        while marks.first?.isFinished == true { marks.removeFirst() }
        if marks.isEmpty { isBehind = false }
        lock.unlock()
        mark.finished.leave()
      }
      lock.lock()
      marks.append(mark)
      lock.unlock()
      buffer.commit()
    }

    /// Waits until the next frame's slot is free, or the limit. Nil when there was nothing to wait for, and always on
    /// the main thread, which is never held here.
    func waitForSlot() -> Wait? {
      guard !Thread.isMainThread, let (first, unfinished) = inTheWay() else { return nil }
      let start = DispatchTime.now()
      var oldest: Mark? = first
      var ranOut = false
      while let mark = oldest, !ranOut {
        ranOut = mark.finished.wait(timeout: start + limit) == .timedOut
        oldest = inTheWay()?.mark
      }
      let ms = Int((DispatchTime.now().uptimeNanoseconds - start.uptimeNanoseconds) / 1_000_000)
      return Wait(ms: ms, unfinished: unfinished, ranOut: ranOut, isNews: ranOut && noteRanOut())
    }

    /// The oldest unfinished frame, if the next frame would write over its slot.
    private func inTheWay() -> (mark: Mark, unfinished: Int)? {
      lock.lock()
      defer { lock.unlock() }
      guard marks.count > Self.mostUnfinished, marks.last !== ranOutAt else { return nil }
      return (marks[0], marks.count)
    }

    private func noteRanOut() -> Bool {
      lock.lock()
      defer { lock.unlock() }
      ranOutAt = marks.last
      guard !isBehind, linesLeft > 0 else { return false }
      isBehind = !marks.isEmpty
      linesLeft -= 1
      return true
    }
  }

  /// The method's return type followed by its argument types, self and _cmd included.
  private static func types(of method: Method) -> [String] {
    let returnType = method_copyReturnType(method)
    var types = [String(cString: returnType)]
    free(returnType)
    for index in 0..<method_getNumberOfArguments(method) {
      guard let argumentType = method_copyArgumentType(method, index) else { return [] }
      types.append(String(cString: argumentType))
      free(argumentType)
    }
    return types
  }
}
