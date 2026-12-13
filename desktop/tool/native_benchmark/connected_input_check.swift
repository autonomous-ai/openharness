// Checks ConnectedInput.swift alone with Command Line Tools: no Flutter, no window.
// Run through test_connected_input.py.
import AppKit

@main
enum ConnectedInputCheck {
  static var failures: [String] = []

  static func expect(_ condition: Bool, _ what: String) {
    if !condition { failures.append(what) }
  }

  static func main() {
    checkKeys()
    for up in [true, false] {
      checkFling(up: up)
      checkWheel(up: up)
    }
    checkScrollEvents()
    if failures.isEmpty {
      print("connected input: ok")
      return
    }
    for failure in failures { print("FAIL: \(failure)") }
    exit(1)
  }

  static func checkKeys() {
    expect(ConnectedInput.keyCode(for: "a") == 0, "a is key code 0")
    expect(ConnectedInput.keyCode(for: "x") == 7, "x is key code 7")
    expect(ConnectedInput.keyCode(for: "q") == 12, "q is key code 12")
    expect(ConnectedInput.keyCode(for: " ") == 49, "space is key code 49")
    expect(ConnectedInput.keyCode(for: "/") == nil, "/ has no key code")
    expect(ConnectedInput.keyCode(for: "A") == nil, "capitals have no key code")
    let events = ConnectedInput.keyEvents(for: "q", windowNumber: 42, timestamp: 1) ?? []
    expect(events.map(\.type) == [.keyDown, .keyUp], "a key is one keyDown then one keyUp")
    expect(events.allSatisfy { $0.characters == "q" && $0.keyCode == 12 && $0.windowNumber == 42 },
           "both key events carry the character, its code and the window")
    expect(ConnectedInput.keyEvents(for: "/", windowNumber: 42, timestamp: 1) == nil, "/ makes no events")
  }

  static func checkFling(up: Bool) {
    let steps = ConnectedInput.trackpadFling(up: up)
    let name = up ? "fling up" : "fling down"
    expect(steps.first?.phase == .began && steps.first?.momentum == CGMomentumScrollPhase.none,
           "\(name) starts with a began finger pan")
    let ended = steps.firstIndex { $0.phase == .ended }
    let momentumBegin = steps.firstIndex { $0.momentum == .begin }
    expect(ended != nil && momentumBegin != nil && ended! < momentumBegin!,
           "\(name) ends its pan before momentum begins")
    expect(ended.map { steps[$0].atMs } == 250, "\(name) pans for 250 ms")
    expect(steps.last?.momentum == .end && steps.last?.phase == nil, "\(name) ends with momentum end")
    expect(steps.last.map { abs($0.atMs - 2_000) <= 10 } ?? false, "\(name) lasts 2,000 ms")
    expect(steps.allSatisfy { ($0.phase == nil) != ($0.momentum == CGMomentumScrollPhase.none) },
           "\(name) steps are either a finger pan or momentum")
    expect(zip(steps, steps.dropFirst()).allSatisfy { $0.atMs < $1.atMs }, "\(name) steps move forward in time")
    expect(steps.allSatisfy { up ? $0.delta >= 0 : $0.delta <= 0 }, "\(name) deltas are all of one sign")
    expect(steps.filter { $0.phase == .changed || $0.momentum == .continuous }.allSatisfy { $0.delta != 0 },
           "\(name) moves on every changed and continuous step")
    // flutterScrollSteps (connected_benchmark_signed_out_test.dart, "the screen-free
    // scroll drive...") mirrors these values: change both together.
    let changed = steps.filter { $0.phase == .changed }
    expect(changed.count == 29, "\(name) has 29 changed steps")
    expect(changed.reduce(0) { $0 + $1.delta } == (up ? 580 : -580), "\(name) pans 580 points")
    expect(changed.last?.atMs == 242, "\(name) changes last at 242 ms")
  }

  static func checkWheel(up: Bool) {
    let steps = ConnectedInput.wheelSteps(up: up)
    expect(steps.count == 40, "a wheel run is 40 notches")
    expect(steps.allSatisfy { $0.phase == nil && $0.momentum == CGMomentumScrollPhase.none },
           "wheel notches have no phases")
    expect(steps.allSatisfy { $0.delta == (up ? 3 : -3) }, "every wheel notch is 3 lines")
    expect(steps.enumerated().allSatisfy { $1.atMs == $0 * 50 }, "wheel notches come 20 per second")
  }

  static func checkScrollEvents() {
    // A scroll CGEvent keeps no window-under-pointer field, so AppKit makes it a
    // windowless event: its locationInWindow must already be the window point.
    let point = CGPoint(x: 320, y: 240)
    // A fling's step, as flutterScrollSteps (connected_benchmark_signed_out_test.dart) mirrors it.
    let pan = ConnectedInput.trackpadFling(up: true)[0]
    if let event = ConnectedInput.scrollEvent(pan, lines: false, at: point), let cg = event.cgEvent {
      expect(event.type == .scrollWheel && event.window == nil, "a trackpad step is a windowless scroll event")
      expect(event.locationInWindow == point, "a scroll event sits at its window point")
      expect(event.phase == .began && event.momentumPhase == [] && event.hasPreciseScrollingDeltas,
             "AppKit reads a trackpad step as a precise began pan")
      expect(cg.getIntegerValueField(.scrollWheelEventIsContinuous) == 1, "a trackpad step is continuous")
      expect(cg.getIntegerValueField(.scrollWheelEventPointDeltaAxis1) == 20, "a trackpad step moves in pixels")
      expect(event.scrollingDeltaY == 20, "a fling step scrolls up 20 points")
    } else {
      expect(false, "a trackpad step makes an event")
    }
    let momentum = ConnectedInput.ScrollStep(phase: nil, momentum: .continuous, delta: 5, atMs: 300)
    if let event = ConnectedInput.scrollEvent(momentum, lines: false, at: point) {
      expect(event.phase == [] && event.momentumPhase == .changed, "a momentum step carries only its momentum phase")
    } else {
      expect(false, "a momentum step makes an event")
    }
    // The embedder scales a line to 40 points and inverts it: flutterScrollSteps
    // (connected_benchmark_signed_out_test.dart) sends this notch as +3 x 40, an up one as -3 x 40.
    let notch = ConnectedInput.wheelSteps(up: false)[0]
    if let event = ConnectedInput.scrollEvent(notch, lines: true, at: point), let cg = event.cgEvent {
      expect(cg.getIntegerValueField(.scrollWheelEventIsContinuous) == 0, "a wheel notch is not continuous")
      expect(cg.getIntegerValueField(.scrollWheelEventDeltaAxis1) == -3, "a wheel notch moves in lines")
      expect(event.phase == [] && event.momentumPhase == [] && !event.hasPreciseScrollingDeltas
               && event.scrollingDeltaY == -3,
             "AppKit reads a wheel notch down as a coarse downward scroll")
    } else {
      expect(false, "a wheel notch makes an event")
    }
  }
}
