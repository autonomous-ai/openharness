// Looks at the screen and uses it as a person does: the words on it and where they are, a click, typing, a key.
import AppKit
import Vision
let a = CommandLine.arguments
func post(_ e: CGEvent?) { e?.post(tap: .cghidEventTap); usleep(40_000) }
switch a[1] {
case "words": // picture -> "x y text", in points: these Macs draw one pixel for each
  guard let image = NSImage(contentsOfFile: a[2])?.cgImage(forProposedRect: nil, context: nil, hints: nil) else { exit(2) }
  let screen = CGSize(width: image.width, height: image.height), request = VNRecognizeTextRequest()
  request.recognitionLevel = .accurate; request.usesLanguageCorrection = false
  try VNImageRequestHandler(cgImage: image).perform([request])
  for one in request.results ?? [] {
    guard let text = one.topCandidates(1).first?.string else { continue }
    print(Int((a.count > 3 ? one.boundingBox.minX : one.boundingBox.midX) * screen.width), Int((1 - one.boundingBox.midY) * screen.height), text)
  }
case "click":
  let at = CGPoint(x: Double(a[2])!, y: Double(a[3])!)
  post(CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: at, mouseButton: .left))
  post(CGEvent(mouseEventSource: nil, mouseType: .leftMouseDown, mouseCursorPosition: at, mouseButton: .left))
  post(CGEvent(mouseEventSource: nil, mouseType: .leftMouseUp, mouseCursorPosition: at, mouseButton: .left))
case "scroll": // where, and how far down
  let at = CGPoint(x: Double(a[2])!, y: Double(a[3])!)
  post(CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: at, mouseButton: .left))
  for _ in 0..<Int(a[4])! { post(CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 1, wheel1: -40, wheel2: 0, wheel3: 0)) }
case "type":
  for c in a[2] {
    let u = Array(String(c).utf16)
    for down in [true, false] {
      let e = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: down)
      e?.flags = []; e?.keyboardSetUnicodeString(stringLength: u.count, unicodeString: u); post(e)
    }
  }
case "key": // key code, then cmd or nothing
  for down in [true, false] {
    let e = CGEvent(keyboardEventSource: nil, virtualKey: CGKeyCode(a[2])!, keyDown: down)
    e?.flags = a.count > 3 ? (a[3] == "cmdshift" ? [.maskCommand, .maskShift] : .maskCommand) : []; post(e)
  }
default: exit(2)
}
