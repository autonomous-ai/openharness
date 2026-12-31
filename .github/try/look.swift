// Looks at the screen and uses it as a person does: the words on it and where they are, a click, typing, a key.
import AppKit
import Vision
let a = CommandLine.arguments
func post(_ e: CGEvent?) { e?.post(tap: .cghidEventTap); usleep(40_000) }
switch a[1] {
case "words": // picture -> "x y text", in points of the screen
  guard let image = NSImage(contentsOfFile: a[2])?.cgImage(forProposedRect: nil, context: nil, hints: nil) else { exit(2) }
  let screen = CGDisplayBounds(CGMainDisplayID()), request = VNRecognizeTextRequest()
  // Three times as large: small words on a wide screen run into one another.
  let big = CGContext(data: nil, width: image.width * 3, height: image.height * 3, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
  big.interpolationQuality = .high; big.draw(image, in: CGRect(x: 0, y: 0, width: big.width, height: big.height))
  request.recognitionLevel = .accurate; request.usesLanguageCorrection = false
  try VNImageRequestHandler(cgImage: big.makeImage()!).perform([request])
  for one in request.results ?? [] {
    guard let text = one.topCandidates(1).first?.string else { continue }
    print(Int(one.boundingBox.midX * screen.width), Int((1 - one.boundingBox.midY) * screen.height), text)
  }
case "mode": // the screen of a throwaway Mac, width and height
  let modes = CGDisplayCopyAllDisplayModes(CGMainDisplayID(), nil) as! [CGDisplayMode]
  guard let one = modes.first(where: { $0.width == Int(a[2])! && $0.height == Int(a[3])! }) else {
    print("no such mode:", modes.map { "\($0.width)x\($0.height)" }.joined(separator: " ")); exit(3) }
  print("screen", a[2], a[3], CGDisplaySetDisplayMode(CGMainDisplayID(), one, nil) == .success ? "set" : "not set")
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
    e?.flags = a.count > 3 ? .maskCommand : []; post(e)
  }
default: exit(2)
}
