// The same reader as MainFlutterWindow, with a private board and no app.
import Cocoa

private let board = NSPasteboard(name: NSPasteboard.Name("harness.picture-check.\(UUID().uuidString)"))
defer { board.releaseGlobally() }

private func check(_ ok: Bool, _ message: String) {
  guard ok else {
    FileHandle.standardError.write(Data("clipboard picture: \(message)\n".utf8))
    exit(1)
  }
}

private func fixture(_ width: Int, _ height: Int) -> Data {
  let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: width, pixelsHigh: height,
    bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
    colorSpaceName: .deviceRGB, bytesPerRow: width * 4, bitsPerPixel: 32)!
  let pixels = rep.bitmapData!
  for i in 0..<(width * height) {
    pixels[i * 4] = UInt8(truncatingIfNeeded: i / 32)
    pixels[i * 4 + 1] = UInt8(truncatingIfNeeded: i / width)
    pixels[i * 4 + 2] = UInt8(truncatingIfNeeded: i / 2048)
    pixels[i * 4 + 3] = 255
  }
  return rep.tiffRepresentation!
}

private func read(_ reply: @escaping (Data?) -> Void) {
  ClipboardPicture.read(board, includeText: false) { answer in
    if case .png(let png) = answer { reply(png) }
    else { reply(nil) }
  }
}

private var received: [Data] = []
let first = fixture(2880, 1800)
let second = fixture(5120, 2880)
for tiff in [first, second, first] {
  board.clearContents()
  check(board.setData(tiff, forType: .tiff), "private board write")
  ClipboardPicture.convert(board.data(forType: .tiff)!) { answer in
    check(Thread.isMainThread, "reply off main")
    if case .png(let data) = answer { received.append(data) }
  }
}
check(received.isEmpty, "TIFF conversion held the caller")
board.clearContents()
let limit = Date(timeIntervalSinceNow: 10)
while received.count < 2 && Date() < limit {
  RunLoop.main.run(mode: .default, before: limit)
}
check(received.count == 2, "two conversions did not finish")
check(NSBitmapImageRep(data: received[0])?.pixelsWide == 2880, "lost first snapshot")
check(NSBitmapImageRep(data: received[1])?.pixelsWide == 5120, "lost second snapshot")
check(board.setData(received[0], forType: .png), "private PNG write")
var pngRead = false
read {
  check($0 == received[0], "PNG changed")
  pngRead = true
}
while !pngRead && Date() < limit {
  RunLoop.main.run(mode: .default, before: limit)
}
check(pngRead, "PNG not returned")
print("clipboard picture: 5 checks passed")
