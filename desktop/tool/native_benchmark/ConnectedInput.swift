// Native key and scroll events for the connected benchmark host. AppKit only, so
// connected_input_check.swift checks it with Command Line Tools; prepare.py appends it
// after ConnectedResourceHost.swift in the copied host only. Never included in Runner.
import AppKit

enum ConnectedInput {
  // ANSI virtual key codes. Lowercase letters and space only: the rig's key stream
  // avoids characters Claude Code treats as commands at an empty prompt.
  private static let keyCodes: [Character: UInt16] = [
    "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9,
    "b": 11, "q": 12, "w": 13, "e": 14, "r": 15, "y": 16, "t": 17, "o": 31, "u": 32,
    "i": 34, "p": 35, "l": 37, "j": 38, "k": 40, "n": 45, "m": 46, " ": 49,
  ]

  static func keyCode(for character: Character) -> UInt16? {
    keyCodes[character]
  }

  static func keyEvents(for character: Character, windowNumber: Int, timestamp: TimeInterval) -> [NSEvent]? {
    guard let code = keyCode(for: character) else { return nil }
    let text = String(character)
    var events: [NSEvent] = []
    for type in [NSEvent.EventType.keyDown, .keyUp] {
      guard let event = NSEvent.keyEvent(
        with: type, location: .zero, modifierFlags: [],
        timestamp: timestamp, windowNumber: windowNumber,
        context: nil, characters: text,
        charactersIgnoringModifiers: text, isARepeat: false,
        keyCode: code
      ) else { return nil }
      events.append(event)
    }
    return events
  }

  struct ScrollStep {
    let phase: CGScrollPhase?
    let momentum: CGMomentumScrollPhase
    let delta: Int32
    let atMs: Int
  }

  /// A trackpad fling as macOS reports one: 250 ms of finger pan at 120 Hz, then
  /// momentum decaying until 2,000 ms. Up is a positive delta (toward older lines).
  static func trackpadFling(up: Bool) -> [ScrollStep] {
    let sign: Int32 = up ? 1 : -1
    let frameMs = 1_000.0 / 120
    var steps: [ScrollStep] = []
    for frame in 0..<30 {
      steps.append(ScrollStep(phase: frame == 0 ? .began : .changed, momentum: .none,
                              delta: 20 * sign, atMs: Int((Double(frame) * frameMs).rounded())))
    }
    steps.append(ScrollStep(phase: .ended, momentum: .none, delta: 0, atMs: 250))
    var frame = 1
    while true {
      let atMs = Int((250 + Double(frame) * frameMs).rounded())
      if atMs >= 2_000 { break }
      let decay = exp(-Double(atMs - 250) / 350)
      steps.append(ScrollStep(phase: nil, momentum: frame == 1 ? .begin : .continuous,
                              delta: max(1, Int32((20 * decay).rounded())) * sign, atMs: atMs))
      frame += 1
    }
    steps.append(ScrollStep(phase: nil, momentum: .end, delta: 0, atMs: 2_000))
    return steps
  }

  /// A mouse wheel run: 40 notches of 3 lines, 20 per second, with no phases.
  static func wheelSteps(up: Bool) -> [ScrollStep] {
    (0..<40).map { ScrollStep(phase: nil, momentum: .none, delta: up ? 3 : -3, atMs: $0 * 50) }
  }

  /// A scroll CGEvent drops the window-under-pointer fields, so AppKit makes it a
  /// windowless event whose locationInWindow is the global point, flipped around the
  /// main display. Placing it there makes locationInWindow the window point, ready
  /// for the host to hand to its own window.
  static func scrollEvent(_ step: ScrollStep, lines: Bool, at windowPoint: CGPoint) -> NSEvent? {
    guard let event = CGEvent(scrollWheelEvent2Source: nil, units: lines ? .line : .pixel,
                              wheelCount: 1, wheel1: step.delta, wheel2: 0, wheel3: 0) else { return nil }
    event.location = CGPoint(x: windowPoint.x, y: CGDisplayBounds(CGMainDisplayID()).height - windowPoint.y)
    event.setIntegerValueField(.scrollWheelEventIsContinuous, value: lines ? 0 : 1)
    event.setIntegerValueField(.scrollWheelEventScrollPhase, value: Int64(step.phase?.rawValue ?? 0))
    event.setIntegerValueField(.scrollWheelEventMomentumPhase, value: Int64(step.momentum.rawValue))
    return NSEvent(cgEvent: event)
  }
}
