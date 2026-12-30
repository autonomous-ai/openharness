import Foundation
import Metal
import ObjectiveC
import os

/// Not a guard yet: it never waits and installs nothing, for the check to fail on.
enum FrameGuard {
  static func install(info: [String: Any]? = Bundle.main.infoDictionary) {}

  static func wrap(_ managerClass: AnyClass?, limit: DispatchTimeInterval = .milliseconds(500)) -> Bool { false }

  static func frames(of queue: MTLCommandQueue, limit: DispatchTimeInterval) -> Frames { Frames(limit: limit) }

  final class Frames {
    struct Wait {
      let ms: Int
      let unfinished: Int
      let ranOut: Bool
      let isNews: Bool
    }

    init(limit: DispatchTimeInterval) {}
    var unfinished: Int { 0 }
    func mark(on queue: MTLCommandQueue) {}
    func waitForSlot() -> Wait? { nil }
  }
}
